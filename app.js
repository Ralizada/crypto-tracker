'use strict';
/* Crypto Tracker PWA — runs entirely in the browser. Data lives in this device's storage only. */

const APP_VERSION = '1.5.0';
const STORE_KEY = 'ctt.pwa.v1';

// ---------------------------------------------------------------- config
const CHAINS = {
  ethereum: { name: 'Ethereum', kind: 'evm', chainid: 1, native: 'ETH', blockscout: 'https://eth.blockscout.com/api', explorer: 'https://etherscan.io/tx/' },
  base: { name: 'Base', kind: 'evm', chainid: 8453, native: 'ETH', blockscout: 'https://base.blockscout.com/api', explorer: 'https://basescan.org/tx/' },
  bsc: { name: 'BNB Chain', kind: 'evm', chainid: 56, native: 'BNB', blockscout: null, explorer: 'https://bscscan.com/tx/' },
  bitcoin: { name: 'Bitcoin', kind: 'btc', native: 'BTC', explorer: 'https://mempool.space/tx/' },
  zcash: { name: 'Zcash', kind: 'zec', native: 'ZEC', explorer: 'https://blockchair.com/zcash/transaction/' },
  manual: { name: 'Other / manual', kind: 'manual', native: null, explorer: '' },
};

const DEFAULT_ASSETS = {
  BTC: 'bitcoin', ETH: 'ethereum', BNB: 'binancecoin', ZEC: 'zcash', USDC: 'usd-coin', USDT: 'tether',
  DAI: 'dai', WETH: 'weth', WBNB: 'wbnb', WBTC: 'wrapped-bitcoin', CBBTC: 'coinbase-wrapped-btc',
  BTCB: 'binance-bitcoin', TWT: 'trust-wallet-token', EURC: 'euro-coin', SOL: 'solana',
  USDBC: 'bridged-usd-coin-base', FDUSD: 'first-digital-usd',
};

// Official token contracts. A token using one of these symbols from any other contract is a fake
// (address poisoning) and is dropped during sync.
const OFFICIAL_TOKENS = {
  ethereum: {
    USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7',
    WETH: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', DAI: '0x6b175474e89094c44da98b954eedeac495271d0f',
    EURC: '0x1abaea1f7c830bd89acc67ec4af516284b1bc33c', CBBTC: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf',
  },
  base: {
    USDC: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', WETH: '0x4200000000000000000000000000000000000006',
    USDBC: '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca', EURC: '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42',
    CBBTC: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf',
  },
};

const TX_TYPES = {
  buy: 'Purchase with euros', sell: 'Sale for euros (taxable)', payment: 'Paid goods/services with crypto (taxable)',
  swap: 'Crypto-to-crypto swap', self_transfer: 'Transfer between my wallets', income: 'Staking / airdrop / reward',
  receive: 'Received - to classify', send: 'Sent - to classify', fee: 'Network fee only',
};
const TAXABLE = new Set(['sell', 'payment']);
const HELP = {
  buy: 'Purchase with euros (MoonPay, Ramp, Mercuryo… in Trust Wallet). Enter the TOTAL euros you paid, fees included, from the email receipt. This is your purchase cost.',
  sell: 'Sale for euros: enter the euros received (before fees) and the fees in €. Taxable.',
  payment: 'You paid for goods or services with crypto. Enter their value in € (empty = market value). Taxable.',
  swap: 'Crypto-to-crypto exchange. Not taxable in France.',
  self_transfer: 'Moving funds between your own wallets. Not taxable, and the purchase cost moves with the coins.',
  income: 'Staking reward, airdrop… Optionally enter a value in € (0 by default, the cautious choice).',
  receive: 'Incoming transfer not classified yet. Change the type: Purchase, Transfer between my wallets, Income…',
  send: "Outgoing transfer not classified yet. Sold for euros on an exchange → 'Sale'. To your own wallet → 'Transfer between my wallets'.",
  fee: 'Only a network fee was paid (token approval, failed transaction).',
};
const SPAM_PAT = /(https?:|www\.|\.com|\.io|\.org|\.net|\.xyz|claim|visit|reward|airdrop|t\.me)/i;

// ---------------------------------------------------------------- storage
function freshDB() {
  const assets = {};
  for (const [s, id] of Object.entries(DEFAULT_ASSETS)) assets[s] = { coingecko_id: id, ignored: 0 };
  return {
    settings: { coingecko_key: '', etherscan_key: '', tax_rate: '31.4', exempt_threshold: '305', swap_basis: 'market' },
    wallets: [], txs: [], assets, prices: {}, manualPrices: {}, histFetched: {},
    current: { t: 0, data: {} }, nextId: 1, nextWalletId: 1, lastSync: null, deleted: {},
  };
}
function loadDB() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const d = JSON.parse(raw), f = freshDB();
      for (const k of Object.keys(f)) if (d[k] === undefined) d[k] = f[k];
      d.settings = { ...f.settings, ...d.settings };
      return d;
    }
  } catch (e) { console.error(e); }
  return freshDB();
}
let DB = loadDB();
function saveDB(changed = true) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(DB)); }
  catch (e) { alert('Could not save data on this device: ' + e.message); }
  if (changed && typeof scheduleCloudSync === 'function') scheduleCloudSync();
}
// Ids that stay unique across devices (old small ids keep working).
const newId = () => Math.max(DB.nextId || 1, Date.now() * 1000 + Math.floor(Math.random() * 1000));
const bumpId = id => { DB.nextId = Math.max(DB.nextId || 1, id + 1); return id; };
const touch = o => { o.u = Date.now(); return o; };
const tomb = key => { (DB.deleted ||= {})[key] = Date.now(); };

// ---------------------------------------------------------------- utils
const $ = s => document.querySelector(s);
const esc = s => (s ?? '').toString().replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, d = 2) => n == null || n === '' || isNaN(n) ? '–' : Number(n).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = (n, d = 2) => n == null || isNaN(n) ? '–' : fmt(n, d) + ' €';
const sEur = n => n == null || isNaN(n) ? '–' : (n >= 0 ? '+' : '−') + fmt(Math.abs(n)) + ' €';
const sPct = n => n == null || !isFinite(n) ? '–' : (n >= 0 ? '+' : '−') + fmt(Math.abs(n), 1) + ' %';
const cls = n => n == null || isNaN(n) ? 'muted' : n >= 0 ? 'good' : 'bad';
const amt = n => n == null ? '' : Number(n).toLocaleString('fr-FR', { maximumFractionDigits: 8 });
const r2 = x => Math.round(x * 100) / 100;
const num = v => { if (v === null || v === undefined || v === '') return null; const x = parseFloat(String(v).replace(',', '.').replace(/\s/g, '')); return isNaN(x) ? null : x; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dayOf = ts => new Date(ts * 1000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
const shiftDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const frDate = d => d.split('-').reverse().join('/');
const localDT = ts => { const d = new Date(ts * 1000), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

async function getJSON(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { Accept: 'application/json' } });
      if (r.status === 429) { last = new Error('rate limited (429)'); log('  rate limited, waiting…'); await sleep(15000 * (i + 1)); continue; }
      if (r.status >= 500) { last = new Error('HTTP ' + r.status); await sleep(3000); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { last = e; if (i < tries - 1) await sleep(2000); }
  }
  throw last;
}

// ---------------------------------------------------------------- sync log
let LOG = [];
function log(msg) {
  const t = new Date().toLocaleTimeString('fr-FR');
  LOG.push(`${t}  ${msg}`); LOG = LOG.slice(-400);
  const el = $('#log'); if (el) { el.textContent = LOG.join('\n'); el.scrollTop = 1e9; }
}

// ---------------------------------------------------------------- automatic clean-up and classification
const isFakeSymbol = s => !!s && /[^\x20-\x7E]/.test(s);   // real tickers are plain ASCII
function autoIgnoreFakes() {
  let n = 0;
  for (const t of DB.txs) {
    if (t.ignored) continue;
    const fakeSym = isFakeSymbol(t.in_asset) || isFakeSymbol(t.out_asset);
    const fakeTx = t.hash && FAKE_ONLY.has(t.chain + '|' + t.hash.toLowerCase());
    if (fakeSym || fakeTx) {
      t.ignored = 1; t.notes = ('Fake token (address poisoning), ignored automatically. ' + (t.notes || '')).trim(); touch(t); n++;
    }
  }
  return n;
}
// Cross-chain swap (e.g. Trust Wallet "USDC to ZEC"): crypto leaves on one chain and another crypto arrives on a
// different chain shortly after, for about the same value. Both sides become one swap (not taxable in France).
function autoPairSwaps() {
  const open = t => !t.ignored && !t.reviewed && !t.pair;
  const sends = DB.txs.filter(t => open(t) && t.type === 'send' && t.out_asset && t.out_amount);
  const recvs = DB.txs.filter(t => open(t) && t.type === 'receive' && t.in_asset && t.in_amount);
  const val = (s, a, ts) => { const p = priceOn(s, dayOf(ts), 3); return p != null ? p * a : null; };
  const cands = [];
  for (const o of sends) for (const i of recvs) {
    if (o.chain === i.chain || o.out_asset === i.in_asset) continue;
    const dt = i.ts - o.ts;
    if (dt < -600 || dt > 3 * 3600) continue;
    const vo = val(o.out_asset, o.out_amount, o.ts), vi = val(i.in_asset, i.in_amount, i.ts);
    if (vo != null && vi != null) { const r = vi / vo; if (r < 0.8 || r > 1.2) continue; }
    else if (dt > 3600) continue;
    cands.push([Math.abs(dt), o, i]);
  }
  cands.sort((a, b) => a[0] - b[0]);
  let n = 0;
  for (const [, o, i] of cands) {
    if (o.pair || i.pair) continue;
    const pair = 'p' + o.id;
    const note = `Cross-chain swap ${o.out_asset} → ${i.in_asset} (paired automatically; edit if wrong)`;
    for (const t of [o, i]) { t.type = 'swap'; t.pair = pair; t.notes = (note + ' ' + (t.notes || '')).trim(); touch(t); }
    n++;
  }
  return n;
}
// A transaction you typed in by hand that the blockchain sync later found too: keep the blockchain row
// (exact amounts, fees) but carry over your classification, euro amounts and notes; drop the hand-typed copy.
function mergeManualIntoChain() {
  const total = t => (t.out_amount || 0) + (t.fee_asset && t.fee_asset === t.out_asset ? (t.fee_amount || 0) : 0);
  const sameDir = (a, b) => (a.in_asset || '').toUpperCase() === (b.in_asset || '').toUpperCase() && (a.out_asset || '').toUpperCase() === (b.out_asset || '').toUpperCase();
  const close = (a, b) => { const x = a.out_amount ? total(a) : a.in_amount || 0, y = b.out_amount ? total(b) : b.in_amount || 0; return x > 0 && Math.abs(x - y) <= x * 0.005; };
  const chainRows = DB.txs.filter(t => t.source !== 'manual' && t.hash);
  let n = 0;
  for (const m of DB.txs.filter(t => t.source === 'manual' && !t.ignored && t.chain !== 'manual')) {
    const c = m.hash ? chainRows.find(t => t.chain === m.chain && t.hash.toLowerCase() === m.hash.trim().toLowerCase() && sameDir(t, m))
                     : chainRows.find(t => t.chain === m.chain && !t.reviewed && sameDir(t, m) && Math.abs(t.ts - m.ts) < 3 * 3600 && close(t, m));
    if (!c) continue;
    if (c.ignored) { c.ignored = 0; c.notes = (c.notes || '').replace(/Fake token[^.]*\.\s*/, ''); }  // the real row wins over the copy
    c.type = m.type; if (m.eur_fiat != null) c.eur_fiat = m.eur_fiat; if (m.eur_fee != null) c.eur_fee = m.eur_fee;
    if (m.pair) c.pair = m.pair;
    c.notes = [m.notes, 'Merged with your manual entry.', c.notes].filter(Boolean).join(' ').trim(); c.reviewed = 1; touch(c);
    tomb('tx:' + m.uid); DB.txs = DB.txs.filter(x => x !== m); n++;
  }
  return n;
}
function autoClean() {
  const a = autoIgnoreFakes(), m = mergeManualIntoChain(), c = dedupeTxs(), b = autoPairSwaps();
  return { fakes: a, swaps: b, dupes: c + m };
}

// ---------------------------------------------------------------- address checks
function addrProblem(chain, a) {
  const kind = (CHAINS[chain] || {}).kind;
  if (kind === 'evm' && !/^0x[0-9a-fA-F]{40}$/.test(a)) return `"${a}" is not a valid ${CHAINS[chain].name} address (0x + 40 characters).`;
  if (kind === 'btc' && !/^(bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/i.test(a)) return `"${a}" is not a Bitcoin address (it should start with bc1, 1 or 3).`;
  if (kind === 'zec' && !/^(t1|t3)[1-9A-HJ-NP-Za-km-z]{33}$|^(zs1|u1)[0-9a-z]{20,}$/.test(a)) return `"${a}" is not a Zcash address (it should start with t1, t3, zs1 or u1).`;
  return null;
}

// ---------------------------------------------------------------- fetchers
const ownAddresses = () => new Set(DB.wallets.map(w => w.address.toLowerCase()));

async function evmCall(chainKey, params) {
  const cfg = CHAINS[chainKey], key = (DB.settings.etherscan_key || '').trim();
  const sources = [];
  if (key) sources.push(['etherscan', 'https://api.etherscan.io/v2/api', { ...params, chainid: cfg.chainid, apikey: key }]);
  if (cfg.blockscout) sources.push(['blockscout', cfg.blockscout, params]);
  if (!sources.length) throw new Error(`No free data source for ${cfg.name}. Enter these transactions manually (or add a paid Etherscan key).`);
  const errors = [];
  for (const [name, base, p] of sources) {
    try {
      const d = await getJSON(base + '?' + new URLSearchParams(p));
      if (Array.isArray(d.result)) return d.result;
      const msg = `${d.message || ''} ${typeof d.result === 'string' ? d.result : ''}`;
      if (/No transactions found|No records found/i.test(msg)) return [];
      if (/Free API access is not supported/i.test(msg)) { errors.push(`the free Etherscan plan doesn't cover ${cfg.name}; add these transactions by hand (+ Add manually)`); continue; }
      errors.push(`${name}: ${msg.trim()}`);
    } catch (e) { errors.push(`${name}: ${e.message}`); }
    await sleep(400);
  }
  throw new Error(errors.join('; '));
}

async function blockscoutV2Tokens(apiBase, address) {
  const out = []; let params = '';
  for (let page = 0; page < 20; page++) {
    const d = await getJSON(`${apiBase}/v2/addresses/${address}/token-transfers?type=ERC-20${params}`);
    for (const it of d.items || []) {
      const tok = it.token || {}, tot = it.total || {};
      out.push({ hash: it.transaction_hash || it.tx_hash, timeStamp: String(Math.floor(Date.parse(it.timestamp) / 1000)),
        from: (it.from || {}).hash, to: (it.to || {}).hash, value: tot.value || '0', tokenDecimal: String(tot.decimals ?? tok.decimals ?? 18),
        tokenSymbol: tok.symbol || '?', tokenName: tok.name || '', contractAddress: tok.address_hash || tok.address || '' });
    }
    if (!d.next_page_params) break;
    params = '&' + new URLSearchParams(d.next_page_params).toString();
    await sleep(300);
  }
  return out;
}
const FAKE_ONLY = new Set();   // chain|hash of transactions that only moved fake tokens (found during sync)
async function fetchEVM(w) {
  const chain = w.chain, cfg = CHAINS[chain], me = w.address.toLowerCase(), mine = ownAddresses(), native = cfg.native;
  const official = OFFICIAL_TOKENS[chain] || {};
  const base = { module: 'account', address: w.address, sort: 'asc', startblock: 0, endblock: 99999999 };
  const normal = await evmCall(chain, { ...base, action: 'txlist' }); await sleep(400);
  const tokens = await evmCall(chain, { ...base, action: 'tokentx' }); await sleep(400);
  if (cfg.blockscout) {   // second source: the explorer's own API sometimes has transfers the legacy API misses
    try {
      const extra = await blockscoutV2Tokens(cfg.blockscout, w.address);
      const k = t => [t.hash, t.from, t.to, t.value, t.contractAddress].map(v => String(v || '').toLowerCase()).join('|');
      const have = new Set(tokens.map(k)); let n = 0;
      for (const t of extra) if (!have.has(k(t))) { tokens.push(t); have.add(k(t)); n++; }
      if (n) log(`  +${n} token transfer(s) found only in the explorer's newer API`);
    } catch (e) { log(`  (explorer v2 API unavailable: ${e.message})`); }
  }
  let internal = [];
  try { internal = await evmCall(chain, { ...base, action: 'txlistinternal' }); }
  catch (e) { log(`  (internal transactions unavailable: ${e.message})`); }
  log(`  ${normal.length} normal, ${tokens.length} token, ${internal.length} internal records`);

  const groups = {};
  const g = (h, ts) => groups[h] ||= { ts: +ts, ins: {}, outs: {}, fee: 0, cp: new Set(), failed: false, spam: false, fake: 0, unknownIn: false };
  const add = (d, s, a) => { if (a > 0) d[s] = (d[s] || 0) + a; };

  for (const t of normal) {
    const x = g(t.hash, t.timeStamp), frm = (t.from || '').toLowerCase(), to = (t.to || '').toLowerCase();
    const failed = String(t.isError || '0') === '1'; x.failed ||= failed;
    const val = Number(BigInt(t.value || 0)) / 1e18;
    if (frm === me) {
      x.fee += Number(BigInt(t.gasUsed || 0) * BigInt(t.gasPrice || 0)) / 1e18;
      if (!failed) add(x.outs, native, val);
      if (to) x.cp.add(to);
    } else if (to === me && !failed) { add(x.ins, native, val); x.cp.add(frm); }
  }
  for (const t of internal) {
    if (String(t.isError || '0') === '1') continue;
    const x = g(t.hash, t.timeStamp), val = Number(BigInt(t.value || 0)) / 1e18;
    const frm = (t.from || '').toLowerCase(), to = (t.to || '').toLowerCase();
    if (to === me) add(x.ins, native, val); else if (frm === me) add(x.outs, native, val);
  }
  const sentByMe = new Set(normal.filter(t => (t.from || '').toLowerCase() === me).map(t => (t.hash || '').toLowerCase()));
  for (const t of tokens) {
    const x = g(t.hash, t.timeStamp);
    const rawSym = (t.tokenSymbol || '?').trim(), sym = rawSym.toUpperCase().slice(0, 20);
    const contract = (t.contractAddress || '').toLowerCase();
    const frm = (t.from || '').toLowerCase(), to = (t.to || '').toLowerCase();
    const isOfficial = !!official[sym] && contract === official[sym];
    // Fakes (address poisoning): a symbol with look-alike letters (e.g. Cyrillic "С" in USDС), a known symbol from the
    // wrong contract, or an unknown token "leaving" your wallet in a transaction you never sent.
    if (isFakeSymbol(rawSym) || (official[sym] && contract && !isOfficial) ||
        (frm === me && !sentByMe.has((t.hash || '').toLowerCase()) && !isOfficial && !(sym in DB.assets))) { x.fake++; continue; }
    const dec = parseInt(t.tokenDecimal || '18', 10);
    const a = Number(BigInt(t.value || 0)) / 10 ** dec;
    if (!a) continue; // zero-value transfers = address poisoning noise
    const known = sym in DB.assets;
    if (!known && (SPAM_PAT.test(t.tokenName || '') || SPAM_PAT.test(sym))) x.spam = true;
    if (to === me) { add(x.ins, sym, a); x.cp.add(frm); if (!known) x.unknownIn = true; }
    if (frm === me) { add(x.outs, sym, a); x.cp.add(to); }
  }

  const rows = [];
  for (const [h, x] of Object.entries(groups)) {
    const ins = x.ins, outs = x.outs, hasIn = Object.keys(ins).length, hasOut = Object.keys(outs).length;
    if (!hasIn && !hasOut && !x.fee) { if (x.fake) FAKE_ONLY.add(chain + '|' + h.toLowerCase()); continue; } // nothing of mine moved (spam/poisoning)
    const others = new Set([...x.cp].filter(a => a !== me));
    const toOwn = others.size > 0 && [...others].every(a => mine.has(a));
    let type;
    if (x.failed || (!hasIn && !hasOut)) type = 'fee';
    else if (hasIn && hasOut) type = 'swap';
    else if (hasOut) type = toOwn ? 'self_transfer' : 'send';
    else type = toOwn ? 'self_transfer' : 'receive';
    const big = d => Object.entries(d).sort((a, b) => b[1] - a[1])[0] || [null, null];
    const [inS, inA] = big(ins), [outS, outA] = big(outs);
    let notes = '';
    if (hasIn > 1 || hasOut > 1) notes = 'Multiple assets: in ' + JSON.stringify(ins) + ' out ' + JSON.stringify(outs);
    const ignored = (x.spam || x.unknownIn) && !hasOut ? 1 : 0;
    if (ignored) notes = (notes + ' Auto-ignored: unknown/spam token.').trim();
    if (x.fake) notes = (notes + ` ${x.fake} fake token transfer(s) dropped.`).trim();
    rows.push({
      uid: `${chain}:${h}:${w.id}`, ts: x.ts, chain, wallet_id: w.id, hash: h, type,
      in_asset: inS, in_amount: inA, out_asset: outS, out_amount: outA,
      fee_asset: x.fee ? native : null, fee_amount: x.fee || null,
      counterparty: [...others].sort().join(',').slice(0, 300), notes, ignored, source: 'chain',
    });
  }
  return rows;
}

async function fetchBTC(w) {
  const mine = ownAddresses(), addr = w.address, txs = [], seen = new Set();
  let last = null;
  for (let i = 0; i < 40; i++) {
    const page = await getJSON(`https://mempool.space/api/address/${addr}/txs` + (last ? `/chain/${last}` : ''));
    if (!page || !page.length) break;
    const fresh = page.filter(t => !seen.has(t.txid));
    if (!fresh.length) break;
    fresh.forEach(t => { seen.add(t.txid); txs.push(t); });
    const conf = page.filter(t => t.status && t.status.confirmed);
    if (conf.length < 25) break;
    last = conf[conf.length - 1].txid; await sleep(500);
  }
  log(`  ${txs.length} Bitcoin transactions`);
  return txs.map(t => {
    const st = t.status || {}, ts = st.block_time || Math.floor(Date.now() / 1000);
    const sent = t.vin.filter(v => v.prevout && mine.has((v.prevout.scriptpubkey_address || '').toLowerCase())).reduce((s, v) => s + v.prevout.value, 0);
    const recv = t.vout.filter(o => mine.has((o.scriptpubkey_address || '').toLowerCase())).reduce((s, o) => s + o.value, 0);
    const fee = t.fee || 0;
    const row = { uid: `bitcoin:${t.txid}`, ts, chain: 'bitcoin', wallet_id: w.id, hash: t.txid, in_asset: null, in_amount: null,
      out_asset: null, out_amount: null, fee_asset: null, fee_amount: null, counterparty: '', notes: st.confirmed ? '' : 'Unconfirmed', ignored: 0, source: 'chain' };
    if (sent > 0) {
      const out = sent - recv - fee;
      row.fee_asset = 'BTC'; row.fee_amount = fee / 1e8;
      if (out <= 0) row.type = 'self_transfer';
      else {
        Object.assign(row, { type: 'send', out_asset: 'BTC', out_amount: out / 1e8 });
        row.counterparty = t.vout.map(o => o.scriptpubkey_address).filter(a => a && !mine.has(a.toLowerCase())).join(',').slice(0, 300);
      }
    } else Object.assign(row, { type: 'receive', in_asset: 'BTC', in_amount: recv / 1e8 });
    return row;
  });
}

async function fetchZEC(w) {
  const addr = w.address;
  const d = await getJSON(`https://api.blockchair.com/zcash/dashboards/address/${encodeURIComponent(addr)}?transaction_details=true&limit=100`);
  const data = d.data || {}, info = data[addr] || Object.values(data)[0] || {};
  const txs = info.transactions || [];
  log(`  ${txs.length} Zcash transactions`);
  if (!txs.length && DB.txs.some(t => t.chain === 'zcash')) log('  (Blockchair returned no history this time, probably temporary. Your saved Zcash transactions are kept.)');
  return txs.map(t => {
    const ts = Math.floor(Date.parse(t.time.replace(' ', 'T') + 'Z') / 1000), bc = +t.balance_change / 1e8;
    const row = { uid: `zcash:${t.hash}:${w.id}`, ts, chain: 'zcash', wallet_id: w.id, hash: t.hash, in_asset: null, in_amount: null,
      out_asset: null, out_amount: null, fee_asset: null, fee_amount: null, counterparty: '', notes: '', ignored: 0, source: 'chain' };
    if (bc >= 0) Object.assign(row, { type: 'receive', in_asset: 'ZEC', in_amount: bc });
    else Object.assign(row, { type: 'send', out_asset: 'ZEC', out_amount: -bc, notes: 'Amount includes the network fee' });
    return row;
  });
}
const FETCHERS = { evm: fetchEVM, btc: fetchBTC, zec: fetchZEC };

// Same blockchain transaction seen from the same side = duplicate, whatever wallet id it was stored under.
// (A transfer between two of your own wallets gives one 'out' row and one 'in' row, which stay separate.)
const txKey = t => !t.hash || t.source === 'manual' ? null :
  `${t.chain}|${t.hash.toLowerCase()}|${t.in_asset ? 'I' + t.in_asset.toUpperCase() : ''}${t.out_asset ? 'O' + t.out_asset.toUpperCase() : ''}`;
// Removes duplicates, keeping the copy you edited (classified, € amount entered…). Deletions sync to other devices.
function dedupeTxs() {
  const score = t => (t.eur_fiat != null ? 8 : 0) + (t.reviewed ? 4 : 0) + (!['receive', 'send'].includes(t.type) ? 2 : 0) + (t.notes ? 1 : 0);
  const best = new Map();
  for (const t of DB.txs) {
    const k = txKey(t); if (!k) continue;
    const o = best.get(k);
    if (!o || score(t) > score(o) || (score(t) === score(o) && t.id < o.id)) best.set(k, t);
  }
  const before = DB.txs.length;
  DB.txs = DB.txs.filter(t => { const k = txKey(t); if (!k || best.get(k) === t) return true; tomb('tx:' + t.uid); return false; });
  return before - DB.txs.length;
}
function mergeRows(rows) {
  const k = txKey;
  const have = new Set(DB.txs.map(t => t.uid)), haveK = new Set(DB.txs.map(k).filter(Boolean));
  let added = 0;
  for (const r of rows) {
    if (have.has(r.uid) || (k(r) && haveK.has(k(r))) || (DB.deleted || {})['tx:' + r.uid]) continue;
    DB.txs.push(touch({ eur_fiat: null, eur_fee: null, reviewed: 0, ...r, id: bumpId(newId()) })); have.add(r.uid); haveK.add(k(r)); added++;
  }
  return added;
}

// ---------------------------------------------------------------- prices (CoinGecko, cached on device)
let lastCg = 0;
async function cg(path) {
  const key = (DB.settings.coingecko_key || '').trim(), wait = key ? 2200 : 6500, dt = Date.now() - lastCg;
  if (dt < wait) await sleep(wait - dt);
  lastCg = Date.now();
  const url = 'https://api.coingecko.com/api/v3' + path + (key ? (path.includes('?') ? '&' : '?') + 'x_cg_demo_api_key=' + encodeURIComponent(key) : '');
  return getJSON(url);
}
const cidOf = sym => { const a = DB.assets[(sym || '').toUpperCase()]; return a && a.coingecko_id ? a.coingecko_id : null; };
function priceOn(sym, date, back = 0) {
  const S = (sym || '').toUpperCase(), cid = cidOf(S), man = DB.manualPrices;
  for (let i = 0; i <= back; i++) {
    const d = i ? shiftDay(date, -i) : date;
    const m = (man['manual:' + S] || {})[d] ?? (cid ? (man[cid] || {})[d] : undefined);
    if (m != null) return m;
    if (cid) { const p = (DB.prices[cid] || {})[d]; if (p != null) return p; }
  }
  return null;
}
const curInfo = sym => { const c = cidOf(sym); return c ? DB.current.data[c] : null; };
const curPrice = sym => { const c = curInfo(sym); return c && c.eur != null ? c.eur : priceOn(sym, today(), 3); };

async function fetchHistory(cid) {
  const d = await cg(`/coins/${encodeURIComponent(cid)}/market_chart?vs_currency=eur&days=365`);
  const store = DB.prices[cid] ||= {}, intraday = {};
  for (const [ms, p] of d.prices || []) {
    const day = new Date(ms).toISOString().slice(0, 10);
    if (ms % 86400000 === 0) store[day] = p; else intraday[day] = p;
  }
  for (const [day, p] of Object.entries(intraday)) if (store[day] == null && day !== today()) store[day] = p;
  DB.histFetched[cid] = Date.now();
  return (d.prices || []).length;
}
async function fetchDayPrice(cid, date) {
  const [y, m, dd] = date.split('-');
  const d = await cg(`/coins/${encodeURIComponent(cid)}/history?date=${dd}-${m}-${y}&localization=false`);
  const p = d && d.market_data && d.market_data.current_price && d.market_data.current_price.eur;
  if (p != null) (DB.prices[cid] ||= {})[date] = p;
  return p;
}
async function refreshCurrent(force = false) {
  const ids = [...new Set(Object.keys(replay().hold).map(cidOf).filter(Boolean))];
  if (!ids.length) return;
  if (!force && Date.now() - DB.current.t < 5 * 60000 && ids.every(i => DB.current.data[i])) return;
  const d = await cg(`/simple/price?ids=${ids.join(',')}&vs_currencies=eur&include_24hr_change=true`);
  for (const [k, v] of Object.entries(d)) DB.current.data[k] = { eur: v.eur, ch24: v.eur_24h_change };
  DB.current.t = Date.now(); saveDB(false);
}

// ---------------------------------------------------------------- sync job
let syncing = false;
async function runSync() {
  if (syncing) return; syncing = true; LOG = [];
  $('#syncBtn').disabled = true; $('#syncBtn').textContent = 'Syncing…'; $('#syncDlg').showModal();
  try {
    if (cloudReady()) { log('Pulling changes from your other devices…'); try { await cloudSync(true); log('  ' + SYNC.status); } catch (e) { log('  sync: ' + e.message); } }
    if (!DB.wallets.length) log('No wallets yet: add your public addresses in Settings.');
    for (const w of DB.wallets) {
      const cfg = CHAINS[w.chain] || {}, f = FETCHERS[cfg.kind];
      if (!f) continue;
      log(`Fetching ${cfg.name} ${w.address.slice(0, 10)}…`);
      const bad = addrProblem(w.chain, w.address);
      if (bad) { log('  SKIPPED: ' + bad + ' Remove it in Settings.'); continue; }
      try { const rows = await f(w); log(`  ${mergeRows(rows)} new transaction(s)`); saveDB(); }
      catch (e) { log(`  ERROR: ${e.message}`); }
    }
    const ac = autoClean();
    if (ac.dupes) log(`Removed ${ac.dupes} duplicate transaction(s).`);
    if (ac.fakes) log(`Ignored ${ac.fakes} fake-token transaction(s) (address poisoning).`);
    log('Downloading EUR price history (one request per coin)…');
    const needed = new Map();
    for (const t of DB.txs) if (!t.ignored) for (const s of [t.in_asset, t.out_asset, t.fee_asset]) {
      const cid = cidOf(s); if (cid && !DB.assets[s.toUpperCase()].ignored) { if (!needed.has(cid)) needed.set(cid, new Set()); needed.get(cid).add(dayOf(t.ts)); }
    }
    for (const cid of needed.keys()) {
      if (Date.now() - (DB.histFetched[cid] || 0) < 6 * 3600000) continue;
      try { log(`  ${cid}: ${await fetchHistory(cid)} daily prices`); saveDB(false); }
      catch (e) { log(`  ${cid}: ${e.message}`); }
    }
    const missing = [];
    for (const [cid, days] of needed) for (const d of days) if ((DB.prices[cid] || {})[d] == null && !(DB.manualPrices[cid] || {})[d]) missing.push([cid, d]);
    if (missing.length) log(`  ${missing.length} older price point(s) to fetch one by one`);
    for (const [cid, d] of missing.slice(0, 60)) {
      try { const p = await fetchDayPrice(cid, d); log(`  ${cid} ${d}: ${p != null ? fmt(p, 4) + ' €' : 'not found'}`); }
      catch (e) { log(`  ${cid} ${d}: ${e.message} (add it manually in the Tax tab if needed)`); }
    }
    const sw = autoPairSwaps(); if (sw) { log(`Paired ${sw} cross-chain swap(s) automatically.`); saveDB(false); }
    log('Current prices…');
    try { await refreshCurrent(true); } catch (e) { log('  ' + e.message); }
    DB.lastSync = Date.now(); saveDB(false);
    if (cloudReady()) { log('Saving to your other devices…'); try { await cloudSync(true); log('  ' + SYNC.status); } catch (e) { log('  sync: ' + e.message); } }
    log('Done.');
  } catch (e) { log('ERROR: ' + e.message); }
  finally {
    syncing = false; $('#syncBtn').disabled = false; $('#syncBtn').textContent = '⟳ Sync';
    render();
  }
}

// ---------------------------------------------------------------- engine
/* Replays the ledger once. Produces:
   - French tax (art. 150 VH bis): PTA and taxable disposals (form 2086)
   - PnL per asset: weighted-average cost, realized gains, fees */
function replay() {
  const marketBasis = DB.settings.swap_basis !== 'carry';
  const txs = DB.txs.filter(t => !t.ignored).sort((a, b) => a.ts - b.ts || a.id - b.id);
  const hold = {}, cost = {}, realized = {}, fees = {}, lastTx = {}, warnings = [], cessions = [], carry = {};
  let pta = 0, invested = 0, cashOut = 0, unclassifiedIn = 0, lastAny = null;
  const add = (o, k, v) => { o[k] = (o[k] || 0) + v; };
  const up = s => s ? s.toUpperCase() : null;
  const take = (S, q, keepCost) => {
    if (!S || !q) return 0;
    const h = hold[S] || 0; let rc = 0;
    if (!keepCost && h > 1e-12) { rc = (cost[S] || 0) * Math.min(q / h, 1); cost[S] = (cost[S] || 0) - rc; }
    hold[S] = h - q;
    if (!keepCost && hold[S] <= 1e-12) cost[S] = 0;
    return rc;
  };
  const put = (S, q, c) => { if (!S || !q) return; add(hold, S, q); add(cost, S, c || 0); };

  for (const t of txs) {
    const d = dayOf(t.ts), inS = up(t.in_asset), outS = up(t.out_asset), feeS = up(t.fee_asset);
    if (inS) lastTx[inS] = t.ts; if (outS) lastTx[outS] = t.ts;
    if (t.type !== 'fee') lastAny = t.ts;

    // --- French tax: disposal valued against the whole portfolio just before it
    if (TAXABLE.has(t.type)) {
      let vgp = 0; const unpriced = [];
      for (const [S, a] of Object.entries(hold)) {
        if (a <= 1e-12 || (DB.assets[S] || {}).ignored) continue;
        const p = priceOn(S, d); if (p == null) unpriced.push(S); else vgp += a * p;
      }
      let pc = t.eur_fiat;
      if (!pc && outS && t.out_amount) { const p = priceOn(outS, d); pc = p != null ? t.out_amount * p : null; }
      const feeEur = t.eur_fee || 0;
      const e = { tx_id: t.id, date: d, type: t.type, asset: outS, amount: t.out_amount, unpriced };
      if (!pc || vgp <= 0) {
        e.error = 'Missing sale price or portfolio value';
        warnings.push(`${d}: cannot compute sale, missing price data (${unpriced.join(', ') || outS})`);
      } else {
        vgp = Math.max(vgp, pc);
        const imputed = pta * pc / vgp, net = pc - feeEur, gain = net - imputed;
        const prevImp = cessions.reduce((s, c) => s + (c.imputed || 0), 0);
        Object.assign(e, { l212_vgp: r2(vgp), l213_prix: r2(pc), l214_frais: r2(feeEur), l215_net_frais: r2(net), l216_soulte: 0,
          l217_net_soulte: r2(pc), l218_net: r2(net), l220_pta: r2(pta + prevImp), l221_fractions: r2(prevImp), l222_soultes_ant: 0,
          l223_pta_net: r2(pta), l224_plus_value: r2(gain), imputed });
        if (unpriced.length) warnings.push(`${d}: no price for ${unpriced.join(', ')}, portfolio value underestimated`);
        pta -= imputed;
      }
      cessions.push(e);
    }

    // --- balances and cost basis
    const self = t.type === 'self_transfer';
    const rcOut = take(outS, t.out_amount, self);
    const rcFee = take(feeS, t.fee_amount, false);
    if (feeS && rcFee) { add(fees, feeS, rcFee); add(realized, feeS, -rcFee); }
    let costIn = 0;
    switch (t.type) {
      case 'buy': {
        costIn = t.eur_fiat;
        if (!costIn) { const p = priceOn(inS, d, 3); costIn = p != null && t.in_amount ? p * t.in_amount : 0; warnings.push(`${d}: purchase of ${inS || '?'} without euro amount, market value used for PnL and 0 for tax`); }
        pta += t.eur_fiat || 0; invested += t.eur_fiat || 0; break;
      }
      case 'income': costIn = t.eur_fiat || 0; pta += t.eur_fiat || 0; break;
      case 'sell': case 'payment': {
        let proceeds = t.eur_fiat;
        if (!proceeds) { const p = priceOn(outS, d, 3); proceeds = p != null ? p * (t.out_amount || 0) : rcOut; }
        if (outS) add(realized, outS, proceeds - (t.eur_fee || 0) - rcOut);
        cashOut += proceeds - (t.eur_fee || 0);
        if (inS) { const p = priceOn(inS, d, 3); costIn = p != null ? p * (t.in_amount || 0) : 0; }
        break;
      }
      case 'swap': {
        let v = null;
        if (t.pair && outS && !inS) { carry[t.pair] = rcOut; if (marketBasis) { const po = priceOn(outS, d, 3); if (po != null) add(realized, outS, po * t.out_amount - rcOut); } break; }
        if (t.pair && inS && !outS) {
          const pi = priceOn(inS, d, 3);
          costIn = marketBasis && pi != null ? pi * t.in_amount : (carry[t.pair] ?? (pi != null ? pi * t.in_amount : 0)); break;
        }
        if (marketBasis) {
          const pi = priceOn(inS, d, 3), po = priceOn(outS, d, 3);
          if (pi != null && t.in_amount) v = pi * t.in_amount; else if (po != null && t.out_amount) v = po * t.out_amount;
        }
        if (v == null) v = rcOut; else if (outS) add(realized, outS, v - rcOut);
        costIn = v; break;
      }
      case 'receive': if (inS && t.in_amount) unclassifiedIn++; break;
    }
    if (self) { if (inS && t.in_amount) add(hold, inS, t.in_amount); }
    else put(inS, t.in_amount, costIn);
    if (t.type === 'buy' && !t.eur_fiat) { /* already warned */ }
  }
  const byChain = {};
  for (const t of txs) {
    const mv = (s, q) => { if (s && q) { const k = s.toUpperCase() + '|' + t.chain; byChain[k] = (byChain[k] || 0) + q; } };
    mv(t.in_asset, t.in_amount); mv(t.out_asset, -(t.out_amount || 0)); mv(t.fee_asset, -(t.fee_amount || 0));
  }
  for (const [S, a] of Object.entries(hold)) if (a < -1e-9) {
    const where = Object.entries(byChain).filter(([k, v]) => k.startsWith(S + '|') && v < -1e-9).map(([k, v]) => `${(CHAINS[k.split('|')[1]] || {}).name || k.split('|')[1]} ${fmt(v, 4)}`);
    warnings.push(`Negative balance for ${S} (${fmt(a, 4)})${where.length ? ' on ' + where.join(', ') : ''}: more went out than came in, so some history is missing (a purchase or transfer not recorded, or a wallet not added).`);
  }
  if (unclassifiedIn) warnings.push(`${unclassifiedIn} incoming transfer(s) still "to classify" are counted at €0 cost, which inflates the PnL. Classify them in Transactions.`);

  for (const k of Object.keys(hold)) if (Math.abs(hold[k]) < 1e-12) delete hold[k];
  return { hold, cost, realized, fees, lastTx, lastAny, pta, invested, cashOut, cessions, warnings };
}

function taxSummary(R, year) {
  const years = {};
  for (const c of R.cessions) {
    const y = c.date.slice(0, 4), Y = years[y] ||= { year: y, total: 0, gain: 0, count: 0 };
    Y.count++; Y.total += c.l213_prix || 0; Y.gain += c.l224_plus_value || 0;
  }
  const rate = (num(DB.settings.tax_rate) ?? 31.4) / 100, thr = num(DB.settings.exempt_threshold) ?? 305;
  const Y = years[year] || { year, total: 0, gain: 0, count: 0 };
  Y.exempt = Y.total <= thr;
  Y.tax = Y.exempt || Y.gain <= 0 ? 0 : r2(Y.gain * rate);
  return { Y, rate: rate * 100, thr, cessions: R.cessions.filter(c => c.date.startsWith(year)) };
}

function portfolio() {
  const R = replay(), items = [];
  let value = 0, basis = 0, unpricedBasis = 0, ch24Eur = 0, valueThen = 0, thenOk = true;
  const lastDay = R.lastAny ? dayOf(R.lastAny) : null;
  const syms = new Set([...Object.keys(R.hold), ...Object.keys(R.realized)]);
  for (const S of syms) {
    const a = R.hold[S] || 0, ign = !!(DB.assets[S] || {}).ignored;
    const p = a > 0 ? curPrice(S) : null, v = p != null ? a * p : null, c = R.cost[S] || 0;
    const info = curInfo(S), ch24 = info ? info.ch24 : null;
    const lt = R.lastTx[S], pThen = lt ? priceOn(S, dayOf(lt), 3) : null;
    const it = { sym: S, amount: a, price: p, value: v, cost: c, avg: a > 1e-12 ? c / a : null,
      unreal: v != null ? v - c : null, unrealPct: v != null && c > 0 ? (v - c) / c * 100 : null,
      realized: R.realized[S] || 0, fees: R.fees[S] || 0, ch24, ignored: ign,
      lastTs: lt, priceThen: pThen, sinceLastPct: p != null && pThen ? (p / pThen - 1) * 100 : null,
      sinceLastEur: p != null && pThen != null ? a * (p - pThen) : null };
    items.push(it);
    if (ign || a <= 0) continue;
    if (v != null) {
      value += v; basis += c;
      if (ch24 != null) ch24Eur += v - v / (1 + ch24 / 100);
      const pl = lastDay ? priceOn(S, lastDay, 3) : null;
      if (pl != null) valueThen += a * pl; else thenOk = false;
    } else unpricedBasis += c;
  }
  items.sort((x, y) => (y.value || 0) - (x.value || 0) || Math.abs(y.realized) - Math.abs(x.realized));
  const netInvested = R.invested - R.cashOut;
  const realizedTotal = Object.values(R.realized).reduce((s, x) => s + x, 0);
  const feesTotal = Object.values(R.fees).reduce((s, x) => s + x, 0);
  return { R, items, value, basis, unpricedBasis, unreal: value - basis, realizedTotal, feesTotal, netInvested,
    totalPnl: R.invested ? value - netInvested : null, totalPct: R.invested ? (value - netInvested) / R.invested * 100 : null,
    ch24Eur, ch24Pct: value ? ch24Eur / (value - ch24Eur) * 100 : null,
    lastDay, sinceLastEur: lastDay && thenOk ? value - valueThen : null, sinceLastPct: lastDay && thenOk && valueThen ? (value / valueThen - 1) * 100 : null };
}

// Daily portfolio value vs net euros invested, from the first transaction to today.
function history() {
  const txs = DB.txs.filter(t => !t.ignored).sort((a, b) => a.ts - b.ts || a.id - b.id);
  if (!txs.length) return [];
  const hold = {}, out = [], lastP = {}; let ni = 0, i = 0;
  const mv = (s, q) => { if (s && q) { const S = s.toUpperCase(); hold[S] = (hold[S] || 0) + q; } };
  const end = today();
  for (let d = dayOf(txs[0].ts); d <= end; d = shiftDay(d, 1)) {
    while (i < txs.length && dayOf(txs[i].ts) <= d) {
      const t = txs[i++];
      mv(t.in_asset, t.in_amount); mv(t.out_asset, -(t.out_amount || 0)); mv(t.fee_asset, -(t.fee_amount || 0));
      if (t.type === 'buy') ni += t.eur_fiat || 0;
      if (t.type === 'sell' || t.type === 'payment') ni -= (t.eur_fiat || 0) - (t.eur_fee || 0);
    }
    let v = 0;
    for (const [S, a] of Object.entries(hold)) {
      if (a <= 1e-12 || (DB.assets[S] || {}).ignored) continue;
      let p = d === end ? curPrice(S) : priceOn(S, d, 0);
      if (p != null) lastP[S] = p; else p = lastP[S]; // carry the last known price over gaps
      if (p != null) v += a * p;
    }
    out.push({ d, v, ni });
  }
  return out;
}

// ---------------------------------------------------------------- UI: portfolio
let PERIOD = 'all';
function renderPortfolio() {
  const P = portfolio();
  $('#pfTotal').textContent = eur(P.value);
  $('#pfPnl').innerHTML = P.totalPnl == null ? '<span class="muted">Enter your purchase amounts to see your profit/loss</span>'
    : `<span class="${cls(P.totalPnl)}">${sEur(P.totalPnl)} (${sPct(P.totalPct)})</span> <span class="muted small">all time vs euros invested</span>`;
  const chips = [];
  if (P.ch24Pct != null) chips.push(`<span class="chip">24h <b class="${cls(P.ch24Eur)}">${sEur(P.ch24Eur)} · ${sPct(P.ch24Pct)}</b></span>`);
  if (P.sinceLastEur != null) chips.push(`<span class="chip">Since last tx (${frDate(P.lastDay)}) <b class="${cls(P.sinceLastEur)}">${sEur(P.sinceLastEur)} · ${sPct(P.sinceLastPct)}</b></span>`);
  if (DB.current.t) chips.push(`<span class="chip muted">Prices ${new Date(DB.current.t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span>`);
  $('#pfChips').innerHTML = chips.join('');

  $('#pfKpis').innerHTML = [
    ['Euros invested', eur(P.R.invested)], ['Taken out (sales)', eur(P.R.cashOut)],
    ['Unrealized PnL', `<span class="${cls(P.unreal)}">${sEur(P.unreal)}</span>`], ['Realized PnL', `<span class="${cls(P.realizedTotal)}">${sEur(P.realizedTotal)}</span>`],
    ['Cost basis (holdings)', eur(P.basis)], ['Network fees paid', eur(P.feesTotal)],
  ].map(([l, v]) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('');

  $('#assetList').innerHTML = P.items.filter(i => i.amount > 1e-12 || Math.abs(i.realized) > 0.005).map((i, k) => `
    <div class="asset" onclick="this.querySelector('.more').classList.toggle('hidden')" style="${i.ignored ? 'opacity:.45' : ''}">
      <div class="top">
        <div><div class="sym">${esc(i.sym)}</div><div class="amt">${amt(i.amount)} · ${i.price != null ? eur(i.price, i.price < 10 ? 4 : 2) : 'no price'}</div></div>
        <div class="val">${i.value != null ? eur(i.value) : '–'}<div class="small ${cls(i.unreal)}">${i.unreal != null ? sEur(i.unreal) + ' · ' + sPct(i.unrealPct) : ''}</div></div>
      </div>
      <div class="sub">
        <div><span>24h</span><b class="${cls(i.ch24)}">${sPct(i.ch24)}</b></div>
        <div><span>Since last tx</span><b class="${cls(i.sinceLastPct)}">${sPct(i.sinceLastPct)}</b></div>
        <div><span>Realized</span><b class="${cls(i.realized)}">${Math.abs(i.realized) > 0.005 ? sEur(i.realized) : '–'}</b></div>
      </div>
      <div class="more hidden">
        Average cost: ${i.avg != null ? eur(i.avg, i.avg < 10 ? 4 : 2) : '–'} · Cost basis: ${eur(i.cost)}<br>
        Last transaction: ${i.lastTs ? frDate(dayOf(i.lastTs)) : '–'} at ${i.priceThen != null ? eur(i.priceThen, i.priceThen < 10 ? 4 : 2) : '–'}
        → ${i.sinceLastEur != null ? `<span class="${cls(i.sinceLastEur)}">${sEur(i.sinceLastEur)}</span> on your current holding` : '–'}<br>
        Fees paid in ${esc(i.sym)}: ${eur(i.fees)}
      </div>
    </div>`).join('') || '<p class="muted">Nothing yet.</p>';
  const w = P.R.warnings.slice();
  if (P.unpricedBasis > 0) w.push('Some holdings have no price; they are left out of the value and the PnL.');
  showWarn('#pfWarn', w);
  renderChart();
}

function renderChart() {
  const H = history();
  let pts = H;
  if (PERIOD !== 'all' && H.length) {
    const start = PERIOD === 'ytd' ? today().slice(0, 4) + '-01-01' : shiftDay(today(), -PERIOD);
    pts = H.filter(p => p.d >= start);
    if (!pts.length) pts = H.slice(-1);
  }
  const el = $('#chart');
  if (pts.length < 2) { el.innerHTML = '<p class="muted small">The chart appears once you have a few days of history and prices.</p>'; $('#periodPnl').textContent = ''; return; }
  const W = 600, Hh = 180, pad = 4, vals = pts.flatMap(p => [p.v, p.ni]);
  let lo = Math.min(...vals), hi = Math.max(...vals); if (hi - lo < 1) { hi += 1; lo -= 1; }
  const x = i => pad + i * (W - 2 * pad) / (pts.length - 1), y = v => Hh - pad - (v - lo) * (Hh - 2 * pad) / (hi - lo);
  const line = k => pts.map((p, i) => `${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(' ');
  const area = `${pad},${Hh} ${line('v')} ${x(pts.length - 1).toFixed(1)},${Hh}`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none">
    <defs><linearGradient id="gv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4f8cff" stop-opacity=".35"/><stop offset="1" stop-color="#4f8cff" stop-opacity="0"/></linearGradient></defs>
    <polygon points="${area}" fill="url(#gv)"/>
    <polyline points="${line('ni')}" fill="none" stroke="#8b92a3" stroke-width="1.5" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>
    <polyline points="${line('v')}" fill="none" stroke="#4f8cff" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <line id="cur" x1="0" x2="0" y1="0" y2="${Hh}" stroke="#e6e8ec" stroke-opacity=".4" vector-effect="non-scaling-stroke" visibility="hidden"/>
  </svg><div class="row between small muted"><span>${frDate(pts[0].d)}</span><span id="chartRead">— value · - - euros invested</span><span>${frDate(pts[pts.length - 1].d)}</span></div>`;
  const a = pts[0], b = pts[pts.length - 1], pnl = (b.v - a.v) - (b.ni - a.ni);
  const base = a.v + Math.max(0, b.ni - a.ni);
  $('#periodPnl').innerHTML = `Profit/loss over this period: <b class="${cls(pnl)}">${sEur(pnl)}</b>${base > 0 ? ` (${sPct(pnl / base * 100)})` : ''} <span class="muted">· value change minus new euros put in</span>`;
  const svg = el.querySelector('svg'), cur = el.querySelector('#cur');
  const read = ev => {
    const r = svg.getBoundingClientRect(), cx = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(cx / r.width * (pts.length - 1)))), p = pts[i];
    cur.setAttribute('x1', x(i)); cur.setAttribute('x2', x(i)); cur.setAttribute('visibility', 'visible');
    $('#chartRead').innerHTML = `${frDate(p.d)}: <b style="color:var(--text)">${eur(p.v)}</b> · invested ${eur(p.ni)}`;
  };
  svg.addEventListener('pointermove', read); svg.addEventListener('pointerdown', read);
  svg.addEventListener('touchmove', e => { read(e); }, { passive: true });
}

// ---------------------------------------------------------------- UI: transactions
function txWarnings(t) {
  const w = [];
  if (t.ignored) return w;
  if ((t.type === 'receive' || t.type === 'send') && !t.reviewed) w.push('Classify this transaction');
  if (t.type === 'buy' && !t.eur_fiat) w.push('Enter the euros you paid');
  if (t.type === 'sell' && !t.eur_fiat) w.push('Enter the euros you received');
  for (const s of [t.in_asset, t.out_asset]) if (s && !(s.toUpperCase() in DB.assets)) w.push(`${s}: no price source (map it in Settings or ignore)`);
  return w;
}
function renderTxs() {
  const ft = $('#fType').value, fc = $('#fChain').value, todo = $('#fTodo').checked, showIgn = $('#fIgnored').checked;
  const all = DB.txs.slice().sort((a, b) => b.ts - a.ts || b.id - a.id);
  const rows = all.filter(t => (!ft || t.type === ft) && (!fc || t.chain === fc) && (showIgn || !t.ignored) && (!todo || txWarnings(t).length));
  $('#txEmpty').classList.toggle('hidden', all.length > 0);
  $('#txList').innerHTML = rows.map(t => {
    const sym = t.in_amount ? t.in_asset : t.out_asset, a = t.in_amount || t.out_amount, p = sym ? priceOn(sym, dayOf(t.ts), 3) : null;
    const expl = t.hash && CHAINS[t.chain] && CHAINS[t.chain].explorer ? CHAINS[t.chain].explorer + t.hash : '';
    return `<div class="tx ${t.ignored ? 'ignored' : ''}" onclick="openTx(${t.id})">
      <div class="l1"><span class="tag t-${t.type}">${esc(TX_TYPES[t.type] || t.type)}</span>
        <span class="small muted">${new Date(t.ts * 1000).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} · ${esc((CHAINS[t.chain] || {}).name || t.chain)}
        ${expl ? `<a href="${esc(expl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">↗</a>` : ''}</span></div>
      <div class="l2"><span>${t.in_amount ? `<span class="good">+${amt(t.in_amount)} ${esc(t.in_asset)}</span> ` : ''}${t.out_amount ? `<span class="bad">−${amt(t.out_amount)} ${esc(t.out_asset)}</span>` : ''}${!t.in_amount && !t.out_amount && t.fee_amount ? `<span class="muted">fee ${amt(t.fee_amount)} ${esc(t.fee_asset)}</span>` : ''}</span>
        <span>${t.eur_fiat != null ? eur(t.eur_fiat) : p != null && a ? `<span class="muted">≈ ${eur(a * p)}</span>` : ''}</span></div>
      ${t.notes ? `<div class="small muted">${esc(t.notes)}</div>` : ''}
      ${txWarnings(t).map(w => `<div class="warn">⚠ ${esc(w)}</div>`).join('')}
    </div>`;
  }).join('');
}

let editing = null;
function setFiatLabels() {
  const t = $('#dType').value;
  $('#lFiat span').textContent = { buy: 'Total € paid (fees incl.)', sell: '€ received (before fees)', payment: 'Value in € of goods/services', income: 'Value in € (optional)' }[t] || '€ amount (not needed)';
  $('#lFiatFee').classList.toggle('hidden', t !== 'sell');
  $('#dHelp').textContent = HELP[t] || '';
}
window.openTx = id => {
  editing = id ? DB.txs.find(t => t.id === id) : null;
  const t = editing || { type: 'buy', chain: 'manual', ts: Math.floor(Date.now() / 1000) };
  $('#dlgTitle').textContent = editing ? 'Edit transaction' : 'Add transaction';
  $('#dType').value = t.type; $('#dDate').value = localDT(t.ts);
  $('#dChain').value = t.chain || 'manual'; $('#dHash').value = t.hash || '';
  $('#dInAmt').value = t.in_amount ?? ''; $('#dInAsset').value = t.in_asset || '';
  $('#dOutAmt').value = t.out_amount ?? ''; $('#dOutAsset').value = t.out_asset || '';
  $('#dFeeAmt').value = t.fee_amount ?? ''; $('#dFeeAsset').value = t.fee_asset || '';
  $('#dFiat').value = t.eur_fiat ?? ''; $('#dFiatFee').value = t.eur_fee ?? '';
  $('#dNotes').value = t.notes || ''; $('#dIgnored').checked = !!t.ignored;
  const chainTx = editing && editing.source !== 'manual';
  ['#dDate', '#dChain', '#dHash', '#dInAmt', '#dInAsset', '#dOutAmt', '#dOutAsset', '#dFeeAmt', '#dFeeAsset'].forEach(s => $(s).disabled = !!chainTx);
  $('#dDelete').classList.toggle('hidden', !editing || !!chainTx);
  setFiatLabels(); $('#txDlg').showModal();
};
function saveTx() {
  const up = v => (v || '').trim().toUpperCase() || null;
  const common = { type: $('#dType').value, eur_fiat: num($('#dFiat').value), eur_fee: num($('#dFiatFee').value),
    notes: $('#dNotes').value, ignored: $('#dIgnored').checked ? 1 : 0, reviewed: 1 };
  const full = { ...common, ts: Math.floor(new Date($('#dDate').value).getTime() / 1000), chain: $('#dChain').value, hash: $('#dHash').value.trim() || null,
    in_amount: num($('#dInAmt').value), in_asset: up($('#dInAsset').value), out_amount: num($('#dOutAmt').value), out_asset: up($('#dOutAsset').value),
    fee_amount: num($('#dFeeAmt').value), fee_asset: up($('#dFeeAsset').value) };
  if (isNaN(full.ts)) return alert('Please enter a date.');
  if (!editing) DB.txs.push(touch({ ...full, id: bumpId(newId()), uid: 'manual:' + Date.now() + Math.random(), source: 'manual', wallet_id: null, counterparty: '' }));
  else { if (editing.pair && common.type !== 'swap') delete editing.pair; touch(Object.assign(editing, editing.source === 'manual' ? full : common)); }
  saveDB(); $('#txDlg').close(); render();
}

// ---------------------------------------------------------------- UI: tax
const LINES = [['l212_vgp', '212 · Valeur globale du portefeuille'], ['l213_prix', '213 · Prix de cession'], ['l214_frais', '214 · Frais de cession'],
  ['l215_net_frais', '215 · Prix net des frais'], ['l216_soulte', '216 · Soulte reçue ou versée'], ['l217_net_soulte', '217 · Prix net des soultes'],
  ['l218_net', '218 · Prix net des frais et soultes'], ['l220_pta', "220 · Prix total d'acquisition"], ['l221_fractions', '221 · Fractions de capital initial'],
  ['l222_soultes_ant', '222 · Soultes reçues antérieurement'], ['l223_pta_net', "223 · Prix total d'acquisition net"], ['l224_plus_value', '224 · Plus-value ou moins-value']];
function renderTax() {
  const ys = $('#taxYear');
  if (!ys.options.length) { const y0 = new Date().getFullYear(); for (let y = y0; y >= 2020; y--) ys.insertAdjacentHTML('beforeend', `<option>${y}</option>`); }
  const R = replay(), T = taxSummary(R, ys.value), Y = T.Y;
  $('#rateTxt').textContent = T.rate + ' %';
  $('#taxKpis').innerHTML = [
    ['Taxable disposals', Y.count], ['Total disposal price', eur(Y.total)],
    ['Net gain / loss', `<span class="${cls(Y.gain)}">${eur(Y.gain)}</span>`],
    [`Estimated tax ${Y.exempt ? '(exempt ≤ ' + T.thr + ' €)' : '(flat tax)'}`, eur(Y.tax)],
    ['Acquisition cost left (PTA)', eur(R.pta)],
  ].map(([l, v]) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('');
  const c = T.cessions;
  $('#taxNone').classList.toggle('hidden', c.length > 0);
  $('#taxTable').classList.toggle('hidden', !c.length);
  if (c.length) {
    let h = '<tr><th>Line</th>' + c.map((x, i) => `<th>#${i + 1} · ${frDate(x.date)}<br><span class="muted">${amt(x.amount)} ${esc(x.asset)}</span></th>`).join('') + '</tr>';
    h += `<tr><td>211 · Date de la cession</td>${c.map(x => `<td>${frDate(x.date)}</td>`).join('')}</tr>`;
    for (const [k, l] of LINES) h += `<tr><td>${l}</td>${c.map(x => `<td>${x.error ? `<span class="warn">${esc(x.error)}</span>` : fmt(x[k])}</td>`).join('')}</tr>`;
    $('#taxTable').innerHTML = h;
  }
  showWarn('#taxWarn', R.warnings);
  $('#priceFix').classList.toggle('hidden', !R.warnings.some(w => w.includes('price')));
}
function showWarn(sel, w) {
  $(sel).classList.toggle('hidden', !w.length);
  $(sel + ' div').innerHTML = w.map(x => `<div class="warn">⚠ ${esc(x)}</div>`).join('');
}

// ---------------------------------------------------------------- CSV / files
function toCSV(rows, cols) {
  const cell = v => v == null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : `"${String(v).replace(/"/g, '""')}"`;
  return '﻿' + [cols.join(';'), ...rows.map(r => cols.map(c => cell(r[c])).join(';'))].join('\r\n');
}
async function shareFile(name, text, mime) {
  const file = new File([text], name, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function exportLedger() {
  const rows = DB.txs.slice().sort((a, b) => a.ts - b.ts).map(t => ({ ...t, date: localDT(t.ts).replace('T', ' '),
    chain_name: (CHAINS[t.chain] || {}).name || t.chain, value_eur: (() => { const s = t.in_amount ? t.in_asset : t.out_asset, a = t.in_amount || t.out_amount, p = s ? priceOn(s, dayOf(t.ts), 3) : null; return p != null && a ? r2(a * p) : null; })() }));
  shareFile('ledger.csv', toCSV(rows, ['date', 'chain_name', 'type', 'in_amount', 'in_asset', 'out_amount', 'out_asset', 'fee_amount', 'fee_asset', 'eur_fiat', 'eur_fee', 'value_eur', 'ignored', 'hash', 'notes']), 'text/csv');
}
function exportTax() {
  const y = $('#taxYear').value, T = taxSummary(replay(), y);
  shareFile(`form2086_${y}.csv`, toCSV(T.cessions, ['date', 'asset', 'amount', ...LINES.map(l => l[0])]), 'text/csv');
}

// ---------------------------------------------------------------- import / backup
function loadScript(src) { return new Promise((ok, ko) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => ko(new Error('Could not load ' + src)); document.head.appendChild(s); }); }

async function importDesktopDb(file) {
  const msg = $('#dataMsg'); msg.textContent = 'Reading database…';
  if (!window.initSqlJs) await loadScript('vendor/sql-wasm.js');
  const SQL = await window.initSqlJs({ locateFile: f => 'vendor/' + f });
  const db = new SQL.Database(new Uint8Array(await file.arrayBuffer()));
  const rows = q => { try { const r = db.exec(q)[0]; return r ? r.values.map(v => Object.fromEntries(r.columns.map((c, i) => [c, v[i]]))) : []; } catch (e) { return null; } };
  const txs = rows('SELECT * FROM txs');
  if (!txs) throw new Error('This file is not a CryptoTaxTracker database (no txs table).');
  if (DB.txs.length && !confirm(`Replace the ${DB.txs.length} transactions on this device with the ${txs.length} from the desktop database?`)) { msg.textContent = 'Cancelled.'; return; }
  const n = freshDB();
  n.settings.swap_basis = DB.settings.swap_basis;
  for (const r of rows('SELECT key, value FROM settings') || []) if (r.key in n.settings) n.settings[r.key] = r.value ?? '';
  for (const r of rows('SELECT * FROM assets') || []) n.assets[String(r.symbol).toUpperCase()] = { coingecko_id: r.coingecko_id || '', ignored: r.ignored ? 1 : 0 };
  n.wallets = (rows('SELECT * FROM wallets') || []).map(r => ({ id: r.id, chain: r.chain, address: r.address, label: r.label || '' }));
  for (const r of rows('SELECT * FROM prices') || []) {
    if (r.eur == null) continue;
    const target = r.manual ? n.manualPrices : n.prices;
    (target[r.coin_id] ||= {})[r.date] = r.eur;
  }
  const F = ['id', 'uid', 'ts', 'chain', 'wallet_id', 'hash', 'type', 'in_asset', 'in_amount', 'out_asset', 'out_amount', 'fee_asset', 'fee_amount',
    'eur_fiat', 'eur_fee', 'counterparty', 'notes', 'ignored', 'reviewed', 'source'];
  n.txs = txs.map(r => Object.fromEntries(F.map(k => [k, r[k] ?? null])));
  n.txs.forEach(t => { t.ignored = t.ignored ? 1 : 0; t.reviewed = t.reviewed ? 1 : 0; t.uid ||= 'imported:' + t.id; });
  n.nextId = Math.max(0, ...n.txs.map(t => t.id)) + 1;
  n.nextWalletId = Math.max(0, ...n.wallets.map(w => w.id)) + 1;
  db.close();
  DB = n; saveDB();
  msg.textContent = `Imported ${n.txs.length} transactions, ${n.wallets.length} wallets and ${Object.values(n.prices).reduce((s, p) => s + Object.keys(p).length, 0)} saved prices. Tap Sync to update prices.`;
  render();
}
function exportBackup() { shareFile(`crypto-tracker-backup-${today()}.json`, JSON.stringify({ app: 'crypto-tracker-pwa', version: APP_VERSION, data: DB }), 'application/json'); }
async function importBackup(file) {
  const j = JSON.parse(await file.text()), d = j.data || j;
  if (!d || !Array.isArray(d.txs)) throw new Error('Not a backup file from this app.');
  if (!confirm(`Replace everything on this device with this backup (${d.txs.length} transactions)?`)) return;
  const f = freshDB(); for (const k of Object.keys(f)) if (d[k] === undefined) d[k] = f[k];
  d.settings = { ...f.settings, ...d.settings };
  DB = d; saveDB(); $('#dataMsg').textContent = `Restored ${d.txs.length} transactions.`; render();
}

// ---------------------------------------------------------------- UI: settings
function renderSetup() {
  $('#wList').innerHTML = DB.wallets.map(w => `<div class="list-item"><div><b>${esc((CHAINS[w.chain] || {}).name || w.chain)}</b> <span class="muted small">${esc(w.label || '')}</span>
    <div class="mono muted">${esc(w.address)}</div></div><button class="btn small danger" onclick="delWallet(${w.id})">Remove</button></div>`).join('') || '<p class="muted small">No wallet yet.</p>';
  const s = DB.settings;
  $('#sCg').value = s.coingecko_key || ''; $('#sEth').value = s.etherscan_key || '';
  $('#sRate').value = s.tax_rate; $('#sThr').value = s.exempt_threshold; $('#sBasis').value = s.swap_basis || 'market';
  const used = new Set(); DB.txs.forEach(t => [t.in_asset, t.out_asset, t.fee_asset].forEach(x => x && used.add(x.toUpperCase())));
  const syms = [...new Set([...Object.keys(DB.assets), ...used])].sort((a, b) => (used.has(b) - used.has(a)) || a.localeCompare(b));
  $('#aList').innerHTML = syms.map(S => { const a = DB.assets[S] || { coingecko_id: '', ignored: 0 }; return `<div class="list-item">
    <b style="width:70px">${esc(S)}${used.has(S) ? '' : ' <span class="muted small">·</span>'}</b>
    <input value="${esc(a.coingecko_id || '')}" placeholder="coingecko id" onchange="saveAsset('${esc(S)}', this.value, null)" style="flex:1">
    <label class="check small"><input type="checkbox" ${a.ignored ? 'checked' : ''} onchange="saveAsset('${esc(S)}', null, this.checked)"> Ignore</label></div>`; }).join('');
  const on = cloudConfigured();
  $('#cForm').classList.toggle('hidden', on); $('#cOn').classList.toggle('hidden', !on);
  if (on) $('#cRepoTxt').textContent = SYNC.repo + (sessionPass ? '' : ' (passphrase needed)');
  setSyncStatus(SYNC.status);
  $('#version').textContent = `Crypto Tracker v${APP_VERSION} · ${DB.txs.length} transactions · last sync ${DB.lastSync ? new Date(DB.lastSync).toLocaleString('fr-FR') : 'never'}`;
}
window.delWallet = id => { if (confirm('Remove this wallet? Its transactions stay in the ledger.')) { const w = DB.wallets.find(x => x.id === id); if (w) tomb('w:' + w.chain + '|' + w.address.toLowerCase()); DB.wallets = DB.wallets.filter(w => w.id !== id); saveDB(); renderSetup(); } };
window.saveAsset = (sym, id, ignored) => {
  const S = (sym || '').trim().toUpperCase(); if (!S) return;
  const a = DB.assets[S] ||= { coingecko_id: '', ignored: 0 };
  if (id !== null) { const n = id.trim(); if (n !== a.coingecko_id) delete DB.histFetched[a.coingecko_id]; a.coingecko_id = n; }
  if (ignored !== null) a.ignored = ignored ? 1 : 0;
  touch(a); saveDB(); renderSetup();
};

// ---------------------------------------------------------------- device sync (encrypted file in a private GitHub repo)
/* The whole database is encrypted on the device (AES-256-GCM, key derived from your passphrase with PBKDF2)
   and stored as one file in a private repo. GitHub only ever sees ciphertext. The token and passphrase stay
   on each device and are never uploaded. Merging is per record, so edits made on two devices are both kept. */
const SYNC_KEY = 'ctt.sync.v1';
const SYNC_FILE = 'crypto-tracker-data.json';
const SYNC = Object.assign({ repo: '', token: '', pass: '', remember: true, sha: null, at: null, status: 'Not connected', busy: false },
  (() => { try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || {}; } catch (e) { return {}; } })());
SYNC.busy = false;
let sessionPass = SYNC.pass || '';
function saveSyncCfg() {
  const { repo, token, remember, sha, at, status } = SYNC;
  localStorage.setItem(SYNC_KEY, JSON.stringify({ repo, token, remember, sha, at, status, pass: remember ? sessionPass : '' }));
}
const cloudConfigured = () => !!(SYNC.repo && SYNC.token);
const cloudReady = () => cloudConfigured() && !!sessionPass;

const b64e = buf => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const b64d = str => Uint8Array.from(atob(str.replace(/\s/g, '')), c => c.charCodeAt(0));
const keyCache = {};
async function deriveKey(pass, saltB64) {
  const id = pass + '|' + saltB64;
  if (keyCache[id]) return keyCache[id];
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return keyCache[id] = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64d(saltB64), iterations: 310000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encryptDB(data, saltB64) {
  saltB64 ||= b64e(crypto.getRandomValues(new Uint8Array(16)));
  const iv = crypto.getRandomValues(new Uint8Array(12)), key = await deriveKey(sessionPass, saltB64);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data)));
  return { app: 'crypto-tracker', v: 1, kdf: 'PBKDF2-SHA256-310000', salt: saltB64, iv: b64e(iv), ct: b64e(ct), at: new Date().toISOString() };
}
async function decryptDB(env) {
  const key = await deriveKey(sessionPass, env.salt);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(env.iv) }, key, b64d(env.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch (e) { throw new Error('Wrong passphrase (the synced data could not be decrypted). Nothing was uploaded.'); }
}

async function gh(method, body, sha) {
  const url = `https://api.github.com/repos/${SYNC.repo}/contents/${SYNC_FILE}`;
  const r = await fetch(url + (method === 'GET' ? '?t=' + Date.now() : ''), {
    method, cache: 'no-store',
    headers: { Authorization: 'Bearer ' + SYNC.token, Accept: 'application/vnd.github+json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify({ message: 'sync ' + new Date().toISOString(), content: btoa(JSON.stringify(body)), ...(sha ? { sha } : {}) }) : undefined,
  });
  if (method === 'GET' && r.status === 404) {
    // 404 is either "no file yet" or "no access to the repo": tell them apart
    const rr = await fetch(`https://api.github.com/repos/${SYNC.repo}`, { cache: 'no-store', headers: { Authorization: 'Bearer ' + SYNC.token } });
    if (rr.status === 404) throw new Error(`Repo ${SYNC.repo} not found, or the token can't access it.`);
    if (rr.status === 401) throw new Error('GitHub token rejected (expired or mistyped).');
    return null;
  }
  if (r.status === 401) throw new Error('GitHub token rejected (expired or mistyped).');
  if (r.status === 403) throw new Error("The token doesn't have write access. Give it Contents: Read and write on this repo.");
  if (r.status === 409 || r.status === 422) { const e = new Error('conflict'); e.conflict = true; throw e; }
  if (!r.ok) throw new Error('GitHub error ' + r.status);
  return r.json();
}

// Record-level merge: newest version of each record wins; deletions win over older versions.
function mergeDB(L, R) {
  const out = { ...freshDB(), ...L };
  const del = { ...(R.deleted || {}) };
  for (const [k, v] of Object.entries(L.deleted || {})) del[k] = Math.max(del[k] || 0, v);
  out.deleted = del;
  const pick = (a, b) => !a ? b : !b ? a : ((b.u || 0) > (a.u || 0) ? b : a);
  const mergeList = (la, ra, keyOf, tombKey) => {
    const m = new Map();
    for (const x of ra || []) m.set(keyOf(x), x);
    for (const x of la || []) m.set(keyOf(x), pick(x, m.get(keyOf(x))));
    return [...m.values()].filter(x => !(del[tombKey(x)] >= (x.u || 0)));
  };
  out.txs = mergeList(L.txs, R.txs, t => t.uid, t => 'tx:' + t.uid);
  out.wallets = mergeList(L.wallets, R.wallets, w => w.chain + '|' + w.address.toLowerCase(), w => 'w:' + w.chain + '|' + w.address.toLowerCase());
  // the same wallet stored under different ids on two devices: point everything at the kept one
  const keep = {}; out.wallets.forEach(w => keep[w.chain + '|' + w.address.toLowerCase()] = w.id);
  const remap = {};
  for (const w of [...(L.wallets || []), ...(R.wallets || [])]) { const id = keep[w.chain + '|' + w.address.toLowerCase()]; if (id != null && id !== w.id) remap[w.id] = id; }
  out.txs.forEach(t => { if (remap[t.wallet_id] != null) t.wallet_id = remap[t.wallet_id]; });
  const ids = new Set();
  for (const t of out.txs) { if (ids.has(t.id)) t.id = newId() + ids.size; ids.add(t.id); }
  out.assets = { ...(R.assets || {}) };
  for (const [k, a] of Object.entries(L.assets || {})) out.assets[k] = pick(a, out.assets[k]);
  out.settings = ((R.settings || {})._u || 0) > ((L.settings || {})._u || 0) ? { ...L.settings, ...R.settings } : { ...R.settings, ...L.settings };
  const deep = (a, b) => { const o = { ...(b || {}) }; for (const [k, v] of Object.entries(a || {})) o[k] = { ...(o[k] || {}), ...v }; return o; };
  out.prices = deep(L.prices, R.prices);
  out.manualPrices = deep(L.manualPrices, R.manualPrices);
  out.histFetched = { ...(R.histFetched || {}) };
  for (const [k, v] of Object.entries(L.histFetched || {})) out.histFetched[k] = Math.max(out.histFetched[k] || 0, v);
  out.current = ((R.current || {}).t || 0) > ((L.current || {}).t || 0) ? R.current : L.current;
  out.nextId = Math.max(L.nextId || 1, R.nextId || 1, ...out.txs.map(t => t.id + 1));
  out.nextWalletId = Math.max(L.nextWalletId || 1, R.nextWalletId || 1);
  out.lastSync = Math.max(L.lastSync || 0, R.lastSync || 0) || null;
  return out;
}

async function cloudSync(quiet = false) {
  if (!cloudConfigured()) return;
  if (!sessionPass) { if (quiet) return; askPass(); if (!sessionPass) return; }
  if (SYNC.busy) return;
  SYNC.busy = true; setSyncStatus('Syncing…');
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await gh('GET');
      let salt = null, sha = null;
      if (remote) {
        const env = JSON.parse(new TextDecoder().decode(b64d(remote.content)));
        const rdb = await decryptDB(env);         // throws on wrong passphrase → never overwrite
        salt = env.salt; sha = remote.sha;
        DB = mergeDB(DB, rdb); mergeManualIntoChain(); dedupeTxs(); saveDB(false);
      }
      try {
        const res = await gh('PUT', await encryptDB(DB, salt), sha);
        SYNC.sha = res.content.sha; SYNC.at = Date.now();
        setSyncStatus('Synced ' + new Date(SYNC.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }));
        break;
      } catch (e) { if (!e.conflict || attempt === 3) throw e; await sleep(800); } // changed elsewhere meanwhile: pull again
    }
  } catch (e) {
    setSyncStatus('Sync error: ' + e.message); throw e;
  } finally { SYNC.busy = false; saveSyncCfg(); render(); }
}
let syncTimer = null;
function scheduleCloudSync() {
  if (!cloudReady()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => cloudSync(true).catch(() => {}), 2500);
}
function setSyncStatus(t) { SYNC.status = t; const el = $('#syncStatus'); if (el) el.textContent = t; }
function askPass() {
  const p = prompt('Sync passphrase (the one you chose when setting up sync):');
  if (p) { sessionPass = p; saveSyncCfg(); }
}
function cloudDisconnect() {
  Object.assign(SYNC, { repo: '', token: '', sha: null, at: null, status: 'Not connected' }); sessionPass = ''; saveSyncCfg();
}
async function cloudConnect() {
  const repo = $('#cRepo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, ''), token = $('#cToken').value.trim(), pass = $('#cPass').value;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return alert('Repo must look like username/crypto-tracker-data');
  if (!token) return alert('Paste your GitHub token.');
  if (pass.length < 8) return alert('Choose a passphrase of at least 8 characters, and write it down. Without it the synced data cannot be recovered.');
  Object.assign(SYNC, { repo, token, remember: $('#cRemember').checked }); sessionPass = pass; saveSyncCfg();
  try { await cloudSync(); $('#cToken').value = ''; $('#cPass').value = ''; }
  catch (e) { if (/Wrong passphrase|not found|rejected/.test(e.message)) { cloudDisconnect(); setSyncStatus('Not connected: ' + e.message); } }
  renderSetup();
}

async function forceUpdate() {
  $('#updBtn').textContent = 'Updating…';
  try {
    if (navigator.serviceWorker) for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
  } catch (e) { console.error(e); }
  location.replace(location.pathname + '?v=' + Date.now());   // your data is kept: only the app files are refreshed
}

// ---------------------------------------------------------------- compare with real on-chain balances
const RPC = { ethereum: 'https://ethereum-rpc.publicnode.com', base: 'https://mainnet.base.org', bsc: 'https://bsc-dataseed.binance.org/' };
const TOKEN_DECIMALS = { USDC: 6, USDT: 6, DAI: 18, WETH: 18, EURC: 6, CBBTC: 8, USDBC: 6 };
async function rpc(url, method, params) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message || 'RPC error'); return j.result;
}
async function rpcBalances(w) {
  const url = RPC[w.chain]; if (!url) return null;
  const out = {}, cfg = CHAINS[w.chain];
  out[cfg.native] = Number(BigInt(await rpc(url, 'eth_getBalance', [w.address, 'latest']))) / 1e18;
  for (const [sym, contract] of Object.entries(OFFICIAL_TOKENS[w.chain] || {})) {
    const data = '0x70a08231' + w.address.toLowerCase().replace('0x', '').padStart(64, '0');
    const v = Number(BigInt(await rpc(url, 'eth_call', [{ to: contract, data }, 'latest']) || '0x0')) / 10 ** (TOKEN_DECIMALS[sym] ?? 18);
    if (v) out[sym] = v;
  }
  return out;
}
async function chainBalances(w) {
  const cfg = CHAINS[w.chain] || {}, out = {};
  if (cfg.kind === 'evm') {   // the chain itself (public node) is the most reliable; explorer only for other tokens
    let viaRpc = null;
    try { viaRpc = await rpcBalances(w); } catch (e) { console.warn('rpc', e); }
    if (viaRpc) {
      if (cfg.blockscout) { try { const ex = await explorerBalances(w); for (const [s, v] of Object.entries(ex)) if (!(s in viaRpc) && !(OFFICIAL_TOKENS[w.chain] || {})[s] && s !== cfg.native) viaRpc[s] = v; } catch (e) {} }
      return viaRpc;
    }
  }
  return explorerBalances(w);
}
async function explorerBalances(w) {
  const cfg = CHAINS[w.chain] || {}, out = {};
  if (cfg.kind === 'evm' && cfg.blockscout) {
    const a = await getJSON(`${cfg.blockscout}/v2/addresses/${w.address}`);
    out[cfg.native] = Number(BigInt(a.coin_balance || '0')) / 1e18;
    const tb = await getJSON(`${cfg.blockscout}/v2/addresses/${w.address}/token-balances`);
    const official = OFFICIAL_TOKENS[w.chain] || {};
    for (const it of Array.isArray(tb) ? tb : tb.items || []) {
      const tok = it.token || {}, raw = (tok.symbol || '').trim(), sym = raw.toUpperCase(), c = (tok.address_hash || tok.address || '').toLowerCase();
      if (isFakeSymbol(raw) || (official[sym] && c !== official[sym]) || (!official[sym] && !(sym in DB.assets))) continue;
      const v = Number(BigInt(it.value || '0')) / 10 ** (parseInt(tok.decimals || '18', 10));
      if (v) out[sym] = (out[sym] || 0) + v;
    }
  } else if (w.chain === 'bsc') {
    const r = await fetch('https://bsc-dataseed.binance.org/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [w.address, 'latest'] }) });
    const j = await r.json(); out.BNB = Number(BigInt(j.result)) / 1e18;
  } else if (cfg.kind === 'btc') {
    const a = await getJSON(`https://mempool.space/api/address/${w.address}`), c = a.chain_stats, m = a.mempool_stats;
    out.BTC = (c.funded_txo_sum - c.spent_txo_sum + m.funded_txo_sum - m.spent_txo_sum) / 1e8;
  } else if (cfg.kind === 'zec') {
    const d = await getJSON(`https://api.blockchair.com/zcash/dashboards/address/${encodeURIComponent(w.address)}`);
    const info = (d.data || {})[w.address] || Object.values(d.data || {})[0] || {};
    out.ZEC = ((info.address || {}).balance || 0) / 1e8;
  }
  return out;
}
async function compareBalances() {
  const el = $('#recon'), btn = $('#reconBtn');
  btn.disabled = true; btn.textContent = 'Checking…'; el.innerHTML = '';
  const live = {}, errors = [];
  for (const w of DB.wallets) {
    if (addrProblem(w.chain, w.address)) continue;
    try { for (const [s, v] of Object.entries(await chainBalances(w))) live[w.chain + '|' + s] = (live[w.chain + '|' + s] || 0) + v; }
    catch (e) { errors.push(`${(CHAINS[w.chain] || {}).name}: ${e.message}`); }
  }
  const app = {};
  for (const t of DB.txs) {
    if (t.ignored) continue;
    const mv = (s, q) => { if (s && q) { const k = t.chain + '|' + s.toUpperCase(); app[k] = (app[k] || 0) + q; } };
    mv(t.in_asset, t.in_amount); mv(t.out_asset, -(t.out_amount || 0)); mv(t.fee_asset, -(t.fee_amount || 0));
  }
  const checked = new Set(DB.wallets.map(w => w.chain));
  const keys = [...new Set([...Object.keys(live), ...Object.keys(app)])].filter(k => checked.has(k.split('|')[0])).sort();
  let liveValue = 0, rows = '';
  for (const k of keys) {
    const [chain, S] = k.split('|'), a = app[k] || 0, l = live[k];
    if (Math.abs(a) < 1e-9 && !l) continue;
    const p = curPrice(S);
    if (l != null && p != null && !(DB.assets[S] || {}).ignored) liveValue += l * p;
    const diff = l == null ? null : a - l, ok = diff != null && Math.abs(diff) <= Math.max(1e-6, Math.abs(l) * 0.002);
    const tip = diff == null ? 'could not read' : ok ? 'OK' : diff > 0 ? 'app has MORE: a send, swap or fee is missing, or a duplicate is counted' : 'app has LESS: a purchase or incoming transfer is missing';
    rows += `<tr><td>${esc((CHAINS[chain] || {}).name || chain)} · <b>${esc(S)}</b></td><td>${amt(a)}</td><td>${l == null ? '–' : amt(l)}</td>
      <td class="${ok ? 'good' : 'bad'}">${diff == null ? '–' : ok ? '✓' : (diff > 0 ? '+' : '') + amt(diff)}${p != null && diff != null && !ok ? `<br><span class="small">${eur(diff * p)}</span>` : ''}</td></tr>
      ${ok || diff == null ? '' : `<tr><td colspan="4" class="warn" style="text-align:left;white-space:normal">↳ ${tip}</td></tr>`}`;
  }
  el.innerHTML = `<div class="small" style="margin:8px 0">Value of your real on-chain balances: <b>${eur(liveValue)}</b> · in the app: <b>${eur(portfolio().value)}</b></div>
    <div class="hscroll"><table><tr><th>Chain · asset</th><th>In app</th><th>On chain</th><th>Difference</th></tr>${rows}</table></div>
    ${errors.map(e => `<div class="warn">⚠ ${esc(e)}</div>`).join('')}
    <p class="muted small">Manual entries on "Other / manual" aren't compared. Tap a chain's transactions (filter in Transactions) to find the missing or extra one.</p>`;
  btn.disabled = false; btn.textContent = 'Check again';
}

// ---------------------------------------------------------------- navigation & wiring
let TAB = 'portfolio';
const TITLES = { portfolio: 'Portfolio', txs: 'Transactions', tax: 'Tax report', setup: 'Settings' };
function show(tab) {
  TAB = tab;
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  for (const t of Object.keys(TITLES)) $('#tab-' + t).classList.toggle('hidden', t !== tab);
  $('#title').textContent = TITLES[tab]; window.scrollTo(0, 0); render();
}
function render() {
  try {
    if (TAB === 'portfolio') renderPortfolio(); else if (TAB === 'txs') renderTxs(); else if (TAB === 'tax') renderTax(); else renderSetup();
  } catch (e) { console.error(e); }
}

function init() {
  const typeOpts = Object.entries(TX_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  $('#dType').innerHTML = typeOpts; $('#fType').insertAdjacentHTML('beforeend', typeOpts);
  $('#dChain').innerHTML = Object.entries(CHAINS).map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join('');
  $('#wChain').innerHTML = Object.entries(CHAINS).filter(([, v]) => v.kind !== 'manual').map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join('');

  document.querySelectorAll('#nav button').forEach(b => b.onclick = () => show(b.dataset.tab));
  document.querySelectorAll('#periodSeg button').forEach(b => b.onclick = () => {
    PERIOD = b.dataset.p === 'all' || b.dataset.p === 'ytd' ? b.dataset.p : +b.dataset.p;
    document.querySelectorAll('#periodSeg button').forEach(x => x.classList.toggle('on', x === b)); renderChart();
  });
  $('#syncBtn').onclick = runSync;
  $('#syncClose').onclick = () => $('#syncDlg').close();
  $('#fChain').insertAdjacentHTML('beforeend', Object.entries(CHAINS).map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join(''));
  ['#fType', '#fChain', '#fTodo', '#fIgnored'].forEach(s => $(s).onchange = renderTxs);
  $('#addTxBtn').onclick = () => openTx(null);
  $('#ledgerCsv').onclick = exportLedger;
  $('#dType').onchange = setFiatLabels;
  $('#dCancel').onclick = () => $('#txDlg').close();
  $('#dSave').onclick = saveTx;
  $('#dDelete').onclick = () => { if (confirm('Delete this manual transaction?')) { tomb('tx:' + editing.uid); DB.txs = DB.txs.filter(t => t !== editing); saveDB(); $('#txDlg').close(); render(); } };
  $('#taxYear').onchange = renderTax;
  $('#taxCsv').onclick = exportTax;
  $('#pfSave').onclick = () => {
    const S = $('#pfSym').value.trim().toUpperCase(), d = $('#pfDate').value, p = num($('#pfEur').value);
    if (!S || !d || p == null) return alert('Enter a symbol, a date and a price.');
    const key = cidOf(S) || 'manual:' + S; (DB.manualPrices[key] ||= {})[d] = p;
    if (!DB.assets[S]) DB.assets[S] = touch({ coingecko_id: '', ignored: 0 });
    saveDB(); renderTax();
  };
  $('#wAdd').onclick = () => {
    const chain = $('#wChain').value; let addr = $('#wAddr').value.trim();
    if (!addr) return alert('Paste a public address.');
    const bad = addrProblem(chain, addr); if (bad) return alert(bad);
    if (CHAINS[chain].kind === 'evm') addr = addr.toLowerCase();
    if (DB.wallets.some(w => w.chain === chain && w.address.toLowerCase() === addr.toLowerCase())) return alert('Already added.');
    const wid = Math.max(DB.nextWalletId || 1, Date.now()); DB.nextWalletId = wid + 1;
    DB.wallets.push(touch({ id: wid, chain, address: addr, label: $('#wLabel').value.trim() || CHAINS[chain].name }));
    $('#wAddr').value = ''; $('#wLabel').value = ''; saveDB(); renderSetup();
  };
  $('#sSave').onclick = () => {
    Object.assign(DB.settings, { coingecko_key: $('#sCg').value.trim(), etherscan_key: $('#sEth').value.trim(),
      tax_rate: String(num($('#sRate').value) ?? 31.4), exempt_threshold: String(num($('#sThr').value) ?? 305), swap_basis: $('#sBasis').value, _u: Date.now() });
    saveDB(); $('#sMsg').textContent = 'Saved.'; setTimeout(() => $('#sMsg').textContent = '', 2000);
  };
  $('#aAdd').onclick = () => { saveAsset($('#aSym').value, $('#aId').value, null); $('#aSym').value = ''; $('#aId').value = ''; };
  $('#impDb').onclick = () => $('#fileDb').click();
  $('#impJson').onclick = () => $('#fileJson').click();
  $('#fileDb').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) try { await importDesktopDb(f); } catch (err) { $('#dataMsg').textContent = 'Import failed: ' + err.message; } };
  $('#fileJson').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) try { await importBackup(f); } catch (err) { $('#dataMsg').textContent = 'Restore failed: ' + err.message; } };
  $('#expJson').onclick = exportBackup;
  $('#cConnect').onclick = cloudConnect;
  $('#cSync').onclick = () => cloudSync().catch(e => alert(e.message));
  $('#cOff').onclick = () => { if (confirm('Stop syncing on this device? Data stays on this device and on GitHub.')) { cloudDisconnect(); renderSetup(); } };
  $('#wipe').onclick = () => { if (confirm('Erase ALL data stored by this app on this device? This also disconnects sync on this device (your synced copy on GitHub is kept).')) { cloudDisconnect(); DB = freshDB(); saveDB(false); render(); } };

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
    // a new version took over: reload once so the new code runs
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded && !syncing) { reloaded = true; location.reload(); } });
  }
  $('#updBtn').onclick = forceUpdate;
  $('#reconBtn').onclick = () => compareBalances().catch(e => { $('#recon').textContent = e.message; $('#reconBtn').disabled = false; });
  const ac = autoClean(); if (ac.fakes + ac.swaps + ac.dupes) saveDB();
  show(DB.txs.length || DB.wallets.length || cloudConfigured() ? 'portfolio' : 'setup');
  // pull changes from other devices when the app opens or comes back to the foreground
  if (cloudConfigured()) cloudSync(false).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && cloudReady()) cloudSync(true).catch(() => {}); });
  // refresh live prices quietly when the app opens
  if (DB.txs.length && navigator.onLine !== false) refreshCurrent(false).then(render).catch(() => {});
}
document.addEventListener('DOMContentLoaded', init);
