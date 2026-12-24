// Pekan Tenang Quant: calm live US-equities bot for predicted.gg.
//
// One pass per invocation by default (cron-friendly); LOOP_SEC>0 repeats.
// Design for MPPM gamma=10 over five NYSE sessions: variance is taxed
// hard, so the edge is finishing slightly green with a tiny drawdown,
// not swinging for size. Gross exposure is capped near 13% of equity,
// any single name near 5%, entries only with trend agreement, every
// position flattened before its session close, and every race order
// tagged mf1.<commit8>.<n> with a persisted counter.
//
// Required env: CT_API_KEY, RACE_COMMIT8 (first 8 hex of submitted
// commit; trading must not start before that commit is submitted).
// Optional: SESSION_OPEN_ISO, SESSION_CLOSE_ISO, FLATTEN=1, DRY_RUN=1,
// STATE_FILE, TRADE_SYMBOLS, LOOP_SEC, FILL_TARGET.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/$/, "");
const KEY = process.env.CT_API_KEY || "";
const COMMIT8 = (process.env.RACE_COMMIT8 || "").trim().toLowerCase();
const DRY = process.env.DRY_RUN === "1";
const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = process.env.STATE_FILE || join(HERE, "..", "race-state.json");

const CFG = {
  symbols: (process.env.TRADE_SYMBOLS || "SPY,QQQ,AAPL,MSFT,NVDA")
    .split(",").map((s) => s.trim().toUpperCase()).filter(Boolean),
  grossCap: 0.13,        // max total long market value / equity
  nameCap: 0.05,         // max single-name market value / equity
  tranche: 0.013,        // per symbol per pass
  stopPct: -0.011,       // per-symbol exit vs average cost
  lockPct: 0.016,        // trim half above this gain vs average cost
  haltPct: -0.007,       // portfolio drawdown from week start: flatten+halt
  maxHourMove: 0.012,    // skip entries after a >1.2% one-hour run
  maxDayRange: 0.035,    // skip names with a >3.5% intraday range
  fillTarget: Number(process.env.FILL_TARGET || 14),
};

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function loadState() {
  if (existsSync(STATE_FILE)) {
    try { return JSON.parse(readFileSync(STATE_FILE, "utf8")); } catch { /* fresh */ }
  }
  return { counter: 0, fills: 0, startEquity: null, halted: false, trimmed: {} };
}

function saveState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
}

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { raw: text }; }
  if (!res.ok) throw new Error(`${init.method || "GET"} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return body;
}

// External quotes: predicted.gg serves none. Yahoo 5-minute chart first,
// Stooq daily bars as a coarse fallback (trend only, smaller trust).
async function yahooBars(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=5m&range=1d`;
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`yahoo ${symbol} ${res.status}`);
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  const closes = result?.indicators?.quote?.[0]?.close || [];
  const bars = closes.filter((c) => typeof c === "number" && c > 0);
  if (bars.length < 22) throw new Error(`yahoo ${symbol} only ${bars.length} bars`);
  return { bars, source: "yahoo5m" };
}

async function stooqBars(symbol) {
  const url = `https://stooq.com/q/d/l/?s=${symbol.toLowerCase()}.us&i=d`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`stooq ${symbol} ${res.status}`);
  const lines = (await res.text()).trim().split("\n").slice(1);
  const bars = lines.map((l) => Number(l.split(",")[4])).filter((c) => c > 0).slice(-40);
  if (bars.length < 22) throw new Error(`stooq ${symbol} only ${bars.length} bars`);
  return { bars, source: "stooq-daily" };
}

async function quote(symbol) {
  try { return await yahooBars(symbol); }
  catch (err) { log(symbol, "yahoo failed:", err.message, "- trying stooq"); }
  return stooqBars(symbol);
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

function analyse(bars) {
  const last = bars[bars.length - 1];
  const open = bars[0];
  const hourAgo = bars[Math.max(0, bars.length - 13)];
  const hi = Math.max(...bars);
  const lo = Math.min(...bars);
  return {
    last,
    ema9: ema(bars.slice(-30), 9),
    ema21: ema(bars.slice(-40), 21),
    vsOpen: last / open - 1,
    hourMove: last / hourAgo - 1,
    dayRange: hi / lo - 1,
  };
}

async function placeOrder(state, order) {
  state.counter += 1;
  const tagged = { ...order, client_order_id: `mf1.${COMMIT8}.${state.counter}` };
  saveState(state); // persist counter before sending: never reuse a tag
  if (DRY) { log("DRY order", JSON.stringify(tagged)); return { dry: true }; }
  const accepted = await api("/v1/orders", { method: "POST", body: JSON.stringify(tagged) });
  log("order", tagged.client_order_id, tagged.side, tagged.symbol, tagged.qty || tagged.notional,
    "->", accepted?.order?.status || accepted?.receipt?.order_id || "accepted");
  return accepted;
}

function positionsOf(payload) {
  const list = Array.isArray(payload) ? payload : payload?.positions || payload?.items || [];
  return list.filter((p) => Math.abs(Number(p.qty)) > 0);
}

async function supportedSymbols() {
  try {
    const page = await api("/v1/instruments?asset_class=stock&limit=500");
    const items = page?.items || page?.instruments || (Array.isArray(page) ? page : []);
    const names = new Set(items.map((i) => String(i.symbol || "").toUpperCase()));
    if (names.size === 0) return CFG.symbols;
    const kept = CFG.symbols.filter((s) => names.has(s));
    log("instruments filter:", CFG.symbols.join(","), "->", kept.join(",") || "(none)");
    return kept;
  } catch (err) {
    log("instruments lookup failed, keeping basket:", err.message);
    return CFG.symbols;
  }
}

function sessionPhase(now) {
  const openIso = process.env.SESSION_OPEN_ISO;
  const closeIso = process.env.SESSION_CLOSE_ISO;
  if (process.env.FLATTEN === "1") return "flatten";
  if (!openIso || !closeIso) return "trade";
  const open = Date.parse(openIso);
  const close = Date.parse(closeIso);
  if (now < open + 5 * 60_000) return "wait-open";       // skip first 5 minutes
  if (now > close - 12 * 60_000) return "flatten";       // out before the bell
  if (now > close - 45 * 60_000) return "late";          // no new entries
  return "trade";
}

async function flattenAll(state, positions, why) {
  for (const p of positions) {
    const qty = Number(p.qty);
    if (!(qty > 0)) continue;
    await placeOrder(state, {
      symbol: p.symbol, asset_class: "stock", side: "sell", type: "market",
      qty: String(qty), time_in_force: "day",
    });
    log("flatten", p.symbol, qty, why);
  }
}

async function pass() {
  if (!KEY) throw new Error("CT_API_KEY is required");
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) {
    throw new Error("RACE_COMMIT8 must be the submitted commit's first 8 hex chars");
  }
  const state = loadState();
  const now = Date.now();
  const phase = sessionPhase(now);
  const account = await api("/v1/account");
  const equity = Number(account.equity);
  const cash = Number(account.cash);
  if (!state.startEquity) { state.startEquity = equity; saveState(state); }
  const positions = positionsOf(await api("/v1/positions"));
  const gross = positions.reduce(
    (sum, p) => sum + Math.abs(Number(p.market_value ?? Number(p.qty) * Number(p.avg_cost || 0))), 0);
  log(`phase=${phase} equity=${equity.toFixed(2)} cash=${cash.toFixed(2)} ` +
      `gross=${(100 * gross / equity).toFixed(2)}% positions=${positions.length} ` +
      `counter=${state.counter} halted=${state.halted}`);

  if (phase === "wait-open") { log("inside first 5 minutes, standing down"); return; }
  if (phase === "flatten") { await flattenAll(state, positions, "session close"); return; }

  const drawdown = equity / state.startEquity - 1;
  if (drawdown <= CFG.haltPct && !state.halted) {
    state.halted = true; saveState(state);
    log(`portfolio halt: drawdown ${(100 * drawdown).toFixed(3)}%`);
    await flattenAll(state, positions, "drawdown halt");
    return;
  }
  if (state.halted) { log("halted for the week, no new risk"); return; }

  // Exits first: per-symbol stop and profit-lock trim.
  const held = new Map(positions.map((p) => [String(p.symbol).toUpperCase(), p]));
  for (const p of positions) {
    const symbol = String(p.symbol).toUpperCase();
    const qty = Number(p.qty);
    const avg = Number(p.avg_cost || 0);
    const mark = Number(p.mark_price || 0);
    if (!(qty > 0 && avg > 0 && mark > 0)) continue;
    const pnl = mark / avg - 1;
    if (pnl <= CFG.stopPct) {
      await placeOrder(state, { symbol, asset_class: "stock", side: "sell",
        type: "market", qty: String(qty), time_in_force: "day" });
      held.delete(symbol);
      log("stop exit", symbol, `${(100 * pnl).toFixed(2)}%`);
    } else if (pnl >= CFG.lockPct && !state.trimmed[symbol]) {
      state.trimmed[symbol] = true; saveState(state);
      await placeOrder(state, { symbol, asset_class: "stock", side: "sell",
        type: "market", qty: String(qty / 2), time_in_force: "day" });
      log("profit lock trim half", symbol, `${(100 * pnl).toFixed(2)}%`);
    }
  }
  if (phase === "late") { log("late session, exits only"); return; }

  // Entries: trend agreement, calm tape, caps respected.
  const symbols = await supportedSymbols();
  let grossNow = gross;
  for (const symbol of symbols) {
    if (grossNow / equity >= CFG.grossCap) { log("gross cap reached"); break; }
    const current = held.get(symbol);
    const currentValue = current
      ? Math.abs(Number(current.market_value ?? Number(current.qty) * Number(current.avg_cost || 0)))
      : 0;
    if (currentValue / equity >= CFG.nameCap) continue;
    let signal;
    try {
      const { bars, source } = await quote(symbol);
      signal = { ...analyse(bars), source };
    } catch (err) { log(symbol, "quote failed:", err.message); continue; }
    const calm = Math.abs(signal.hourMove) < CFG.maxHourMove && signal.dayRange < CFG.maxDayRange;
    const uptrend = signal.ema9 > signal.ema21 && signal.last > signal.ema21 && signal.vsOpen > 0;
    log(symbol, signal.source, `last=${signal.last.toFixed(2)} ema9=${signal.ema9.toFixed(2)} ` +
        `ema21=${signal.ema21.toFixed(2)} vsOpen=${(100 * signal.vsOpen).toFixed(2)}% ` +
        `hour=${(100 * signal.hourMove).toFixed(2)}% range=${(100 * signal.dayRange).toFixed(2)}% ` +
        `trend=${uptrend} calm=${calm}`);
    if (!uptrend || !calm) continue;
    const room = Math.min(
      CFG.tranche * equity,
      CFG.nameCap * equity - currentValue,
      CFG.grossCap * equity - grossNow,
      cash * 0.5,
    );
    if (room < 50) continue;
    const qty = Math.floor((room / signal.last) * 1e6) / 1e6;
    if (!(qty > 0)) continue;
    await placeOrder(state, { symbol, asset_class: "stock", side: "buy",
      type: "market", qty: String(qty), time_in_force: "day" });
    grossNow += qty * signal.last;
  }
  saveState(state);
}

const loopSec = Number(process.env.LOOP_SEC || 0);
await pass();
if (loopSec > 0) {
  log(`looping every ${loopSec}s`);
  setInterval(() => pass().catch((e) => log("pass failed:", e.message)), loopSec * 1000);
}
