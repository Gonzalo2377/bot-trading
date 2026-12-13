// Simulador con dinero ficticio y panel en el navegador.
//
//   node src/simulador.js              -> EN DIRECTO con precios reales de Binance (puerto 8787)
//   node src/simulador.js --repeticion -> REPETICIÓN acelerada del periodo de prueba (puerto 8788)
//   node src/simulador.js --nube       -> UNA PASADA para la nube (GitHub Actions cada hora): vuelve a simular
//                                         desde el día de arranque con precios reales y escribe docs/estado.json
//
// Usa la estrategia, los mercados, las reglas y el cerebro de config.simulator.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { ROOT, TF_MS, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { Cerebro, describeSignal } from './cerebro.js';
import { loadUniverse, makeStepper, prepare, decide } from './cartera.js';
import { loadContext, downloadContext, contextLookup } from './contexto.js';
import { keepAwake } from './despierto.js';
import { jugarLiga, MONEDAS_LIGA } from './liga.js';
import { avisar } from './avisos.js';
import { sinCaidaLibre } from './regimen.js';

const REPLAY = process.argv.includes('--repeticion');
const CLOUD = process.argv.includes('--nube');
const PORT = Number(process.env.PORT) || (REPLAY ? 8788 : 8787);
const S = config.simulator;
const X = S.costs || config.intraday; // comisiones que se cobran en la simulación
const TF = S.timeframe;
const RULES = S.rules;
const WINDOW = 600; // velas que se usan para calcular indicadores en directo
const BRAIN_FILE = path.join(ROOT, 'data', 'cerebro.json');
const LIVE_FILE = path.join(ROOT, 'data', 'directo.json'); // dinero, operaciones e historial del modo en directo

const filtroCaida = (st) => (S.sinCaidaLibre ? sinCaidaLibre(st) : st);
const strategy = filtroCaida(make(S.strategy.family, S.strategy.params));
const LTF = S.strategy.timeframe || TF; // velas con las que se deciden las compras
const SC = S.short?.enabled ? S.short : null;
const shortStrategy = SC ? filtroCaida(makeShort(SC.strategy.family, SC.strategy.params)) : null;
const days = (bars, tf) => Math.round((bars * TF_MS[tf]) / 864e5);
const shortLabel = shortStrategy ? shortStrategy.label.replace('en 7 días', `en ${days(168, SC.timeframe)} días`) : null; // la comparación usa 168 velas
const strategyInfo = { sinCaida: !!S.sinCaidaLibre, label: strategy.label, description: strategy.description, timeframe: LTF, highDays: days(S.strategy.params.n, LTF), rr: S.strategy.params.rr, short: shortStrategy ? { label: shortLabel, timeframe: SC.timeframe, gap: SC.strategy.params.gap, rr: SC.strategy.params.rr, weakDays: days(168, SC.timeframe), lowDays: days(24, SC.timeframe) } : null };

// Radar para el panel: lo cerca que está cada mercado de dar una señal de compra o de venta (con la última vela larga cerrada)
const radar = {};
function radarUpdate(sym, li, lInd, si, sInd, into = radar) {
  const r = (into[sym] = { ...(into[sym] || {}) });
  if (lInd && li >= 0) Object.assign(r, { hh: lInd.hh[li], ema200: lInd.ema200[li], lt: true, ...(lInd.reg ? { caida: lInd.reg[li] === 'caida' } : {}) });
  if (sInd && si >= 0) {
    const rel = sInd.rel?.[si];
    Object.assign(r, { ll: sInd.ll[si], btcDown: rel ? rel.btcDown : null, diff: rel ? rel.diff : null, ...(sInd.reg ? { caidaS: sInd.reg[si] === 'caida' } : {}) });
  }
}
const lastClosedStart = (tf, t) => Math.floor((t + TF_MS[TF]) / TF_MS[tf]) * TF_MS[tf] - TF_MS[tf];

// Estrategias que deciden con velas más largas (4h) hechas a partir de las de 1h. La cuenta (stops y objetivos) se mueve con las de 1h.
const SLOW = [...(LTF !== TF ? [{ strategy, tf: LTF }] : []), ...(shortStrategy ? [{ strategy: shortStrategy, tf: SC.timeframe }] : [])];
const SLOW_TFS = [...new Set(SLOW.map((x) => x.tf))];
// Con compras en velas largas, la estrategia de 1h no da señales (solo se usa para preparar indicadores)
const stepStrategy = LTF !== TF ? { ...strategy, entry: () => null } : strategy;
const slowExtras = (markets) =>
  SLOW.map(({ strategy: st, tf }) => ({
    strategy: st,
    tf,
    markets: markets.map((m) => {
      const candles = resample(m.candles, TF, tf);
      return { sym: m.sym, candles, byTime: new Map(candles.map((c, i) => [c.t, i])) };
    }),
  }));

// Barra de agresividad: del 1 al 10. El nivel es el riesgo por operación (5 = 0,5 %, 10 = 1 %). node src/agresividad.js
const BASE_LEVEL = Math.round(S.riskPct * 1000);
let level = BASE_LEVEL;
const newTrader = (lv = level) =>
  new PaperTrader({
    capital: config.initialCapital,
    feePct: X.feePct,
    slippagePct: X.slippagePct,
    riskPct: lv / 1000,
    dailyLossLimitPct: config.dailyLossLimitPct,
    killSwitchPct: S.killSwitchPct,
    strategy,
    maxOpen: RULES.maxOpen ?? Infinity,
    maxOpenShort: RULES.maxOpenShort ?? RULES.maxOpen ?? Infinity,
  });
const newBrain = () => new Cerebro({ feePct: X.feePct, slippagePct: X.slippagePct });
let trader = newTrader();
let brain = newBrain();
let symbols = [];
let ctxData = await loadContext();
let ctxAt = contextLookup(ctxData);
const view = { btcUp: null }; // para enseñar en el panel

// Velocidades de la repetición: horas simuladas por cada décima de segundo
const SPEEDS = { lenta: 1, media: 4, rapida: 24, turbo: 96, final: 100000 };
const state = { mode: CLOUD ? 'nube' : REPLAY ? 'repeticion' : 'directo', status: 'arrancando', speed: SPEEDS.turbo, paused: false, connected: false };
let restartReplay = null;
// Precio de las últimas horas de cada mercado (minigráfico y variación en 24 h). Cada modo pone su fuente.
let priceSeries = () => ({});
const seriesFrom = (closes) => {
  const last = closes.at(-1);
  const prev = closes.length > 24 ? closes[closes.length - 25] : null;
  return { spark: closes.slice(-72), chg24: prev ? last / prev - 1 : null };
};

// ---------- Fuente: REPETICIÓN ----------
async function startReplay() {
  state.status = 'el cerebro está estudiando 2023–2024…';
  const { markets } = await loadUniverse(S.symbols, TF, S.start);
  symbols = markets.map((m) => m.sym);
  const start = Date.parse(S.start + 'T00:00:00Z');
  const split = Date.parse(S.split + 'T00:00:00Z');
  const end = Math.min(Date.now(), Math.max(...markets.map((m) => m.candles.at(-1).t)));
  const btc = markets.find((m) => m.sym === 'BTCUSDT');

  // El cerebro aprende de 2023–2024 sin operar; luego la repetición empieza en 2025 con lo aprendido
  const extra = slowExtras(markets);
  let step = makeStepper({ markets, strategy: stepStrategy, trader, brain, rules: RULES, ctxAt, tf: TF, extra });
  for (let t = start; t < split; t += TF_MS[TF]) step(t, false);
  const studied = brain ? JSON.parse(JSON.stringify(brain)) : null;

  state.replay = { from: split, to: end };
  let t;
  priceSeries = () => {
    const out = {};
    for (const m of markets) {
      const i = m.byTime.get(t - TF_MS[TF]);
      if (i === undefined) continue;
      out[m.sym] = seriesFrom(m.candles.slice(Math.max(0, i - 71), i + 1).map((c) => c.c));
    }
    return out;
  };
  const begin = () => {
    t = split;
    state.status = 'en marcha';
    trader.log(`Repetición del ${new Date(split).toLocaleDateString('es-ES')} al ${new Date(end).toLocaleDateString('es-ES')} con dinero ficticio. Mismas reglas que en directo.`);
    if (brain) trader.log(`El cerebro empieza sabiendo lo que aprendió de ${brain.learned} señales de 2023–2024, y seguirá aprendiendo de cada operación.`);
  };
  restartReplay = () => {
    trader = newTrader();
    if (studied) {
      brain = newBrain();
      brain.load(JSON.parse(JSON.stringify(studied)));
    }
    step = makeStepper({ markets, strategy: stepStrategy, trader, brain, rules: RULES, ctxAt, tf: TF, extra });
    state.paused = false;
    begin();
  };
  begin();

  const longX = LTF !== TF ? extra.find((x) => x.strategy === strategy) : { tf: TF, markets };
  const shortX = extra.find((x) => x.strategy === shortStrategy);
  const radarAt = (tNow) => {
    for (const sym of symbols) {
      const lm = longX.markets.find((m) => m.sym === sym);
      const sm = shortX?.markets.find((m) => m.sym === sym);
      const li = lm?.byTime.get(lastClosedStart(longX.tf, tNow)) ?? -1;
      const si = sm?.byTime.get(lastClosedStart(shortX.tf, tNow)) ?? -1;
      radarUpdate(sym, li, lm?.ind, si, sm?.ind);
    }
  };
  const tick = () => {
    if (!state.paused && t <= end) {
      for (let k = 0; k < state.speed && t <= end; k++) {
        step(t, true);
        if (Math.floor(t / TF_MS[TF]) % 4 === 0) trader.sampleEquity();
        t += TF_MS[TF];
      }
      radarAt(t - TF_MS[TF]);
      const bi = btc?.byTime.get(t - TF_MS[TF]);
      if (bi !== undefined) view.btcUp = btc.candles[bi].c > btc.ind.ema200[bi];
      if (t > end && state.status !== 'terminada') {
        state.status = 'terminada';
        trader.sampleEquity();
        trader.log('Repetición terminada.');
      }
    }
    setTimeout(tick, 100);
  };
  tick();
}

// ---------- Fuente: EN DIRECTO ----------
async function fetchRecent(sym, tf = TF) {
  const url = `https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=${tf}&limit=${WINDOW + 1}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const now = Date.now();
  return (await res.json()).filter((k) => k[6] < now).map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
}

async function prepareBrainLive() {
  if (!brain) return;
  try {
    brain.load(JSON.parse(await fs.readFile(BRAIN_FILE, 'utf8')));
    trader.log(`Cerebro cargado: recuerda ${brain.learned} señales de sesiones anteriores.`);
    return;
  } catch {}
  // Primera vez: estudia el histórico descargado
  state.status = 'el cerebro está estudiando el histórico…';
  const { markets } = await loadUniverse(S.symbols, TF, S.start);
  const step = makeStepper({ markets, strategy: stepStrategy, trader, brain, rules: RULES, ctxAt, tf: TF, extra: slowExtras(markets) });
  const start = Date.parse(S.start + 'T00:00:00Z');
  const end = Math.max(...markets.map((m) => m.candles.at(-1).t));
  for (let t = start; t <= end; t += TF_MS[TF]) step(t, false);
  brain.open.clear();
  trader.now = Date.now();
  trader.log(`El cerebro ha estudiado ${brain.learned} señales del histórico (${S.start} a hoy).`);
}

async function saveLive() {
  await fs.writeFile(LIVE_FILE + '.tmp', JSON.stringify(trader.save()));
  await fs.rename(LIVE_FILE + '.tmp', LIVE_FILE);
  if (brain) await fs.writeFile(BRAIN_FILE, JSON.stringify(brain));
}

async function startLive() {
  let resumed = false;
  let lastSeen = {};
  try {
    trader.restore(JSON.parse(await fs.readFile(LIVE_FILE, 'utf8')));
    lastSeen = Object.fromEntries([...trader.prices].map(([s, p]) => [s, p.candleT]));
    resumed = true;
  } catch {}
  await prepareBrainLive();
  const history = new Map();
  const slowHist = new Map(SLOW_TFS.map((tf) => [tf, new Map()])); // velas largas (4h) de las estrategias lentas
  for (const sym of S.symbols) {
    try {
      const h = await fetchRecent(sym);
      if (h.length < 300) continue;
      history.set(sym, h);
      for (const tf of SLOW_TFS) slowHist.get(tf).set(sym, await fetchRecent(sym, tf));
      const last = h.at(-1);
      trader.prices.set(sym, { price: last.c, t: last.t, candleT: last.t });
    } catch {}
  }
  symbols = [...history.keys()];
  if (resumed) {
    // Velas que pasaron mientras estaba apagado: se ejecutan compras pendientes y se revisan stops y objetivos
    let missed = 0;
    for (const [sym] of history) if (lastSeen[sym] != null) trader.prices.set(sym, { ...trader.prices.get(sym), candleT: lastSeen[sym] });
    for (const [sym, h] of history) {
      const from = lastSeen[sym];
      if (from == null) continue;
      for (const c of h) if (c.t >= from) {
        trader.onCandle(sym, { ...c, closed: true });
        missed++;
      }
      const last = h.at(-1);
      trader.prices.set(sym, { price: last.c, t: last.t, candleT: last.t });
    }
    trader.log(`Simulación retomada: capital ${trader.equity().toLocaleString("es-ES", { maximumFractionDigits: 2 })} €, ${trader.trades.length} operaciones cerradas hasta ahora${missed ? `, revisadas ${missed} velas que pasaron mientras estaba apagado` : ''}.`);
  }
  trader.now = Date.now();
  if (!resumed) trader.log(`Simulación en directo iniciada con ${symbols.length} mercados. Las compras se deciden al cierre de cada vela de ${LTF}${shortStrategy ? ` y las ventas en corto al de cada vela de ${SC.timeframe}` : ''}.`);
  setInterval(() => {
    trader.now = Date.now();
    trader.sampleEquity();
  }, 60_000);
  trader.sampleEquity();
  setInterval(async () => {
    try {
      ctxData = await downloadContext();
      ctxAt = contextLookup(ctxData);
    } catch {}
  }, 3 * 36e5);
  setInterval(() => saveLive().catch(() => {}), 60_000);
  const bye = () => saveLive().finally(() => process.exit(0));
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);

  const radarLive = () => {
    const lh = LTF === TF ? history : slowHist.get(LTF);
    const sh = shortStrategy ? slowHist.get(SC.timeframe) : null;
    const btcS = sh?.get('BTCUSDT');
    const bh = history.get('BTCUSDT');
    if (bh && view.btcUp == null) view.btcUp = bh.at(-1).c > prepare(strategy, bh).ema200[bh.length - 1];
    for (const sym of symbols) {
      const lc = lh.get(sym);
      const sc = sh?.get(sym);
      radarUpdate(sym, lc ? lc.length - 1 : -1, lc ? prepare(strategy, lc) : null, sc ? sc.length - 1 : -1, sc ? prepare(shortStrategy, sc, { btc: btcS, ctxAt }) : null);
    }
  };
  try { radarLive(); } catch {}
  priceSeries = () => {
    const out = {};
    for (const [sym, h] of history) {
      const closes = h.slice(-72).map((c) => c.c);
      const p = trader.prices.get(sym)?.price;
      if (p) closes.push(p); // y el precio de ahora (vela en curso)
      out[sym] = seriesFrom(closes);
    }
    return out;
  };

  // Las velas de todos los mercados cierran a la vez: se esperan unos segundos y se decide en bloque
  const batch = new Map(); // t -> símbolos con vela cerrada
  const evaluate = (t) => {
    const syms = batch.get(t) || new Set();
    batch.delete(t);
    const btcHist = history.get('BTCUSDT');
    const btcInd = btcHist ? prepare(strategy, btcHist) : null;
    const bi = btcHist ? btcHist.findIndex((c) => c.t === t) : -1;
    view.btcUp = bi >= 0 ? btcHist[bi].c > btcInd.ema200[bi] : null;
    const ctx = ctxAt(t + TF_MS[TF]);
    const items = [];
    if (LTF === TF) for (const sym of syms) {
      const hist = history.get(sym);
      const i = hist.length - 1;
      if (hist[i].t !== t) continue;
      const ind = prepare(strategy, hist);
      const sig = strategy.entry(i, ind, hist);
      if (sig) items.push({ sym, sig, features: describeSignal({ sym, candles: hist, ind, i, btcUp: view.btcUp, ctx, side: sig.side }) });
    }
    decide({ items, trader, brain, rules: RULES, t });
  };

  // Estrategias lentas: cuando cierra una vela de 4h. Se opera en la apertura de la siguiente vela de 1h (que es la misma hora).
  const batchSlow = new Map(); // "tf|t" -> símbolos
  const evaluateSlow = (tf, t4) => {
    const key = tf + '|' + t4;
    const syms = batchSlow.get(key) || new Set();
    batchSlow.delete(key);
    const hs = slowHist.get(tf);
    const btc4 = hs.get('BTCUSDT');
    const ctx = ctxAt(t4 + TF_MS[tf]);
    const items = [];
    for (const { strategy: st } of SLOW.filter((x) => x.tf === tf)) {
      for (const sym of syms) {
        const hist = hs.get(sym);
        const i = hist.length - 1;
        if (hist[i].t !== t4 || i < 201) continue;
        const ind = prepare(st, hist, { btc: btc4, ctxAt });
        const sig = st.entry(i, ind, hist);
        if (sig) items.push({ sym, sig, features: describeSignal({ sym, candles: hist, ind, i, btcUp: view.btcUp, ctx, side: sig.side }) });
      }
    }
    decide({ items, trader, brain, rules: RULES, t: t4 + TF_MS[tf] - TF_MS[TF] });
    try { radarLive(); } catch {}
  };

  const connect = () => {
    const tfs = [TF, ...SLOW_TFS];
    const streams = symbols.flatMap((s) => tfs.map((tf) => `${s.toLowerCase()}@kline_${tf}`)).join('/');
    const ws = new WebSocket(`wss://data-stream.binance.vision/stream?streams=${streams}`);
    ws.onopen = () => {
      state.connected = true;
      state.status = 'en marcha';
    };
    ws.onmessage = (ev) => {
      const { data } = JSON.parse(ev.data);
      const k = data?.k;
      if (!k) return;
      const sym = k.s;
      const candle = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, closed: k.x };
      if (k.i !== TF) {
        // Vela de 4h: solo sirve para las señales (la cuenta se mueve con las de 1h)
        if (!candle.closed || !slowHist.get(k.i)?.has(sym)) return;
        const h4 = slowHist.get(k.i).get(sym);
        if (h4.at(-1)?.t === candle.t) h4[h4.length - 1] = candle;
        else h4.push(candle);
        if (h4.length > WINDOW) h4.shift();
        const key = k.i + '|' + candle.t;
        if (!batchSlow.has(key)) {
          batchSlow.set(key, new Set());
          setTimeout(() => evaluateSlow(k.i, candle.t), 9000);
        }
        batchSlow.get(key).add(sym);
        return;
      }
      trader.onCandle(sym, candle);
      trader.now = Math.max(trader.now, Date.now());
      if (!candle.closed) return;
      const hist = history.get(sym);
      if (hist.at(-1)?.t === candle.t) hist[hist.length - 1] = candle;
      else hist.push(candle);
      if (hist.length > WINDOW) hist.shift();
      brain?.onCandle(sym, candle);
      if (!batch.has(candle.t)) {
        batch.set(candle.t, new Set());
        setTimeout(() => evaluate(candle.t), 8000);
      }
      batch.get(candle.t).add(sym);
    };
    ws.onclose = () => {
      state.connected = false;
      state.status = 'reconectando…';
      setTimeout(connect, 3000);
    };
    ws.onerror = () => ws.close();
  };
  connect();
}

// ---------- NUBE: una pasada y fuera ----------
// No guarda la cuenta entre pasadas: cada hora vuelve a simular desde el día de arranque con las velas reales.
// Con las mismas velas sale exactamente lo mismo, así que equivale a un bot encendido sin parar
// (stops y objetivos se revisan con el máximo y el mínimo de cada vela de 1 h, como en la repetición).
const CLOUD_DIR = path.join(ROOT, 'nube');
const DOCS = path.join(ROOT, 'docs');

async function fetchFrom(sym, from) {
  const out = [];
  for (let start = from; ; ) {
    const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=${TF}&limit=1000&startTime=${start}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    for (const k of rows) if (k[6] < Date.now()) out.push({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] });
    if (rows.length < 1000) return out;
    start = rows.at(-1)[0] + TF_MS[TF];
  }
}

async function runCloud() {
  await fs.mkdir(CLOUD_DIR, { recursive: true });
  await fs.mkdir(DOCS, { recursive: true });
  // Día y hora de arranque: se fija la primera vez y no cambia
  const startFile = path.join(CLOUD_DIR, 'inicio.json');
  let start;
  try {
    start = JSON.parse(await fs.readFile(startFile, 'utf8')).start;
  } catch {
    start = Math.floor(Date.now() / TF_MS[TF]) * TF_MS[TF];
    await fs.writeFile(startFile, JSON.stringify({ start, fecha: new Date(start).toISOString() }, null, 2) + '\n');
  }
  await fs.mkdir(path.join(ROOT, 'data'), { recursive: true });
  for (let k = 0; k < 3; k++) {
    try { ctxData = await downloadContext(); break; } catch {} // miedo/codicia y VIX (si fallan, se sigue sin ellos)
  }
  ctxAt = contextLookup(ctxData);
  // El cerebro empieza siempre con lo que sabía el día de arranque (así todas las pasadas coinciden)
  if (brain) {
    const brainFile = path.join(CLOUD_DIR, 'cerebro_inicio.json');
    try {
      brain.load(JSON.parse(await fs.readFile(brainFile, 'utf8')));
    } catch {
      try {
        const b = await fs.readFile(BRAIN_FILE, 'utf8');
        brain.load(JSON.parse(b));
        await fs.writeFile(brainFile, b);
      } catch {}
    }
  }
  // Velas de 1 h desde 1.500 horas antes del arranque (para que las medias de 200 velas de 4 h estén listas)
  const markets = [];
  for (const sym of S.symbols) {
    try {
      const candles = await fetchFrom(sym, start - 1500 * TF_MS[TF]);
      if (candles.length > 300) markets.push({ sym, candles, byTime: new Map(candles.map((x, i) => [x.t, i])) });
    } catch (e) {
      console.log(`${sym}: no se pudieron descargar las velas (${e.message})`);
    }
  }
  if (!markets.some((m) => m.sym === 'BTCUSDT')) throw new Error('Sin velas de Bitcoin: no se puede decidir nada. Se deja el estado anterior.');
  symbols = markets.map((m) => m.sym);
  const extra = slowExtras(markets);
  const brainSaved = brain ? JSON.stringify(brain) : null; // lo que sabe el cerebro el día de arranque, igual para todos los niveles
  const first = Math.min(...markets.map((m) => m.candles[0].t));
  const end = Math.max(...markets.map((m) => m.candles.at(-1).t));
  // Una cuenta completa por cada nivel de agresividad (1 a 10): mismas señales, distinto riesgo. La barra del panel elige cuál se ve.
  const simulate = (lv) => {
  let br = brain;
  if (lv !== BASE_LEVEL) { trader = newTrader(lv); br = brainSaved ? newBrain() : null; br?.load(JSON.parse(brainSaved)); }
  const step = makeStepper({ markets, strategy: stepStrategy, trader, brain: br, rules: RULES, ctxAt, tf: TF, extra });
  trader.now = start;
  trader.log(`Bot en la nube en marcha desde el ${new Date(start).toLocaleString('es-ES', { timeZone: 'Europe/Madrid', dateStyle: 'long', timeStyle: 'short' })}. Revisa los precios cada hora con dinero ficticio.`);
  trader.sampleEquity();
  for (let t = first; t <= end; t += TF_MS[TF]) {
    step(t, t >= start);
    if (t >= start && Math.floor(t / TF_MS[TF]) % 4 === 0) trader.sampleEquity();
  }
  // Último precio de cada moneda (en la primera hora aún no ha pasado ninguna vela operable y faltaría)
  for (const m of markets) {
    const last = m.candles.at(-1);
    if (!trader.prices.has(m.sym)) trader.prices.set(m.sym, { price: last.c, t: last.t, candleT: last.t });
  }
  trader.now = Math.max(start, end + TF_MS[TF]);
  trader.sampleEquity();
  return trader;
  };
  const accounts = new Map();
  const mainTrader = trader;
  for (let lv = 1; lv <= 10; lv++) { trader = mainTrader; accounts.set(lv, simulate(lv)); }
  trader = mainTrader;
  levelSummary = [...accounts].map(([n, x]) => ({ n, equity: x.equity(), dd: x.maxDD || 0, trades: x.trades.length, open: x.positions.size }));

  // Radar, Bitcoin y minigráficos con la última vela cerrada
  const longX = LTF !== TF ? extra.find((x) => x.strategy === strategy) : { tf: TF, markets };
  const shortX = extra.find((x) => x.strategy === shortStrategy);
  for (const sym of symbols) {
    const lm = longX.markets.find((m) => m.sym === sym);
    const sm = shortX?.markets.find((m) => m.sym === sym);
    radarUpdate(sym, lm?.byTime.get(lastClosedStart(longX.tf, end)) ?? -1, lm?.ind, sm?.byTime.get(lastClosedStart(shortX.tf, end)) ?? -1, sm?.ind);
  }
  const btc = markets.find((m) => m.sym === 'BTCUSDT');
  view.btcUp = btc.candles.at(-1).c > btc.ind.ema200[btc.candles.length - 1];
  priceSeries = () => Object.fromEntries(markets.map((m) => [m.sym, seriesFrom(m.candles.slice(-72).map((x) => x.c))]));

  Object.assign(state, { status: 'en marcha', connected: true, updated: Date.now(), lastCandle: end, start });
  try { franja = JSON.parse(await fs.readFile(path.join(CLOUD_DIR, 'franja.json'), 'utf8')); } catch {}
  for (const [lv, x] of accounts) {
    trader = x; level = lv;
    await fs.writeFile(path.join(DOCS, lv === BASE_LEVEL ? 'estado.json' : `nivel-${lv}.json`), payload());
  }
  trader = mainTrader; level = BASE_LEVEL;
  // Liga de bots: empieza a la hora guardada en nube/liga.json. Si algo falla, el bot sigue igual.
  try {
    const ligaFile = path.join(CLOUD_DIR, 'liga.json');
    let ligaStart;
    try { ligaStart = JSON.parse(await fs.readFile(ligaFile, 'utf8')).start; } catch {
      ligaStart = end + TF_MS[TF];
      await fs.writeFile(ligaFile, JSON.stringify({ start: ligaStart, fecha: new Date(ligaStart).toISOString() }) + '\n');
    }
    const bySym = Object.fromEntries(markets.map((m) => [m.sym, m]));
    for (const sym of MONEDAS_LIGA) if (!bySym[sym]) {
      const candles = await fetchFrom(sym, start - 1500 * TF_MS[TF]);
      bySym[sym] = { sym, candles, byTime: new Map(candles.map((x, i) => [x.t, i])) };
    }
    const { liga, vistas } = jugarLiga({ bySym, start: ligaStart, ctxAt, costs: { feePct: X.feePct, slippagePct: X.slippagePct }, nuevoCerebro: brainSaved ? () => { const b = newBrain(); b.load(JSON.parse(brainSaved)); return b; } : null });
    // El panel completo de cada bot (bot-<id>.json): se ve al elegirlo en la liga
    for (const { bot, trader: cuenta, lista, radar: xs, cerebro } of vistas) {
      const rad = {}, [lx, sx] = xs;
      if (lx) for (const sym of lista) {
        const lm = lx.markets.find((m) => m.sym === sym), sm = sx?.markets.find((m) => m.sym === sym), k = lastClosedStart('4h', end);
        radarUpdate(sym, lm.byTime.get(k) ?? -1, lm.ind, sm?.byTime.get(k) ?? -1, sm?.ind, rad);
      }
      const snap = cuenta.snapshot();
      if (bot.quieto) for (const p of snap.positions) p.stop = null;
      await fs.writeFile(path.join(DOCS, `bot-${bot.id}.json`), payload({
        ...snap,
        bot: { id: bot.id, nombre: bot.nombre, que: bot.que, quieto: !!bot.quieto },
        state: { ...state, start: ligaStart },
        strategy: bot.quieto ? { rr: 3, short: null } : { highDays: days(bot.compra.n, '4h'), rr: bot.compra.rr, short: bot.corto ? { gap: bot.corto.gap > -100 ? bot.corto.gap : null, rr: bot.corto.rr, weakDays: days(168, '4h'), lowDays: days(bot.corto.low ?? 24, '4h') } : null },
        symbols: lista,
        rules: { ...RULES, maxOpen: bot.maxCompras, maxOpenShort: bot.corto ? bot.maxCortos : 0 },
        radar: rad,
        series: Object.fromEntries(lista.map((sym) => [sym, seriesFrom(bySym[sym].candles.slice(-72).map((x) => x.c))])),
        closeOnly: false,
        brain: (cerebro ?? brain)?.summary() ?? null,
        aggr: null,
        band: null,
        settings: { feePct: X.feePct, slippagePct: X.slippagePct, riskPct: cuenta.riskPct, killSwitchPct: S.killSwitchPct },
      }));
    }
    await fs.writeFile(path.join(DOCS, 'liga.json'), JSON.stringify(liga));
    console.log('Liga: ' + liga.bots.map((b) => `${b.nombre} ${b.equity.toFixed(2)} €`).join(' · '));
  } catch (e) {
    console.log('Liga: esta pasada no se pudo jugar (' + e.message + ')');
  }
  await avisar({ events: mainTrader.events, now: mainTrader.now, file: path.join(CLOUD_DIR, 'avisos.json'), velasDe: (s) => markets.find((m) => m.sym === s)?.candles, copia: path.join(DOCS, 'aviso.png') });
  // La página: el mismo panel, avisado de que lee el estado de un archivo en vez de hablar con el simulador
  const html = (await fs.readFile(path.join(ROOT, 'src', 'panel.html'), 'utf8')).replace('<script>', '<script>window.NUBE = true;</script>\n<script>');
  await fs.writeFile(path.join(DOCS, 'index.html'), html);
  await fs.writeFile(path.join(DOCS, '.nojekyll'), '');
  console.log(`Pasada hecha: ${symbols.length} monedas, velas hasta ${new Date(end + TF_MS[TF]).toISOString()}, capital ${trader.equity().toFixed(2)} €, ${trader.trades.length} operaciones cerradas, ${trader.positions.size} abiertas.`);
}

// ---------- Panel web ----------
let franja = null; // lo que es normal a los N días según las pruebas (nube/franja.json)
let levelSummary = null; // en la nube: cómo va la cuenta de cada nivel de agresividad
const panelHtml = await fs.readFile(path.join(ROOT, 'src', 'panel.html'), 'utf8');
const clients = new Set();

function contextNow() {
  const c = ctxAt(trader.now || Date.now());
  return { ...c, btcUp: view.btcUp };
}

const payload = (extra) => // extra: lo que cambia al enseñar otro bot de la liga
  JSON.stringify({
    ...trader.snapshot(),
    state,
    strategy: strategyInfo,
    symbols,
    timeframe: TF,
    rules: RULES,
    radar,
    series: priceSeries(),
    closeOnly: !!trader.closeOnly,
    longTf: LTF,
    brain: brain?.summary() ?? null,
    context: contextNow(),
    aggr: { level, base: BASE_LEVEL, levels: levelSummary },
    band: franja?.niveles?.[level] ? { d: franja.dias, ...franja.niveles[level] } : null,
    settings: { feePct: X.feePct, slippagePct: X.slippagePct, riskPct: trader.riskPct, killSwitchPct: S.killSwitchPct },
    ...extra,
  });

if (!CLOUD) setInterval(() => {
  const data = `data: ${payload()}\n\n`;
  for (const res of clients) res.write(data);
}, REPLAY ? 300 : 1000);

if (!CLOUD) http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.readFile(path.join(ROOT, 'src', 'panel.html'), 'utf8').then((h) => res.end(h), () => res.end(panelHtml)); // se relee: así los cambios del panel se ven al recargar
    }
    if (url.pathname === '/eventos') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: ${payload()}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/control' && req.method === 'POST') {
      const a = url.searchParams.get('accion');
      if (a === 'pausa') state.paused = !state.paused;
      if (a in SPEEDS) state.speed = SPEEDS[a];
      if (a === 'reiniciar' && restartReplay) restartReplay();
      if (a === 'agresividad') {
        const n = Math.round(Number(url.searchParams.get('nivel')));
        if (n >= 1 && n <= 10 && n !== level) {
          level = n;
          trader.riskPct = n / 1000;
          trader.log(`Agresividad en ${n}: las próximas operaciones arriesgan un ${(n / 10).toLocaleString('es-ES')} % del capital. Las abiertas siguen igual.`);
        }
      }
      if (a === 'solo_cierre' || a === 'operar') {
        trader.closeOnly = a === 'solo_cierre';
        trader.log(trader.closeOnly ? 'Modo SOLO CERRAR: no abrirá operaciones nuevas; las abiertas siguen con su stop y su objetivo.' : 'Modo OPERAR: vuelve a abrir operaciones cuando haya señal.');
      }
      res.writeHead(204);
      return res.end();
    }
    res.writeHead(404);
    res.end();
  })
  .listen(PORT, '127.0.0.1', () => console.log(`Panel: http://localhost:${PORT}  (${REPLAY ? 'repetición' : 'en directo'})`));

if (CLOUD) await runCloud();
else if (REPLAY) startReplay();
else {
  // Mientras vigila en directo, el ordenador no se suspende por inactividad
  if (keepAwake()) console.log('El ordenador no se suspenderá mientras el simulador esté en marcha.');
  startLive();
}
